// FFmpeg status for Settings and video conversion, and an optional install through winget.
//
// Finding FFmpeg means running `ffmpeg -version` on each candidate, so the frontend only
// asks when a feature needs it and keeps the answer. "Install for me" uses winget's
// per-user FFmpeg package: it needs no administrator rights and adds FFmpeg to the user's
// PATH, which the next status check reads from the registry without a restart.
use crate::domain::media::ffmpeg::FfmpegTools;
use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    pub path: Option<String>,
    // Why FFmpeg is unavailable, or a note about a configured path that was skipped.
    pub message: Option<String>,
    // Whether "Install for me" can run winget on this computer.
    pub can_install: bool,
}

pub fn ffmpeg_status(configured: Option<&str>) -> FfmpegStatus {
    let can_install = install::is_available();
    match FfmpegTools::resolve(configured) {
        Ok(tools) => FfmpegStatus {
            available: true,
            path: Some(tools.ffmpeg.to_string_lossy().into_owned()),
            message: tools.notice,
            can_install,
        },
        Err(message) => FfmpegStatus {
            available: false,
            path: None,
            message: Some(message),
            can_install,
        },
    }
}

pub async fn install_with_winget() -> Result<(), String> {
    install::run().await
}

#[cfg(windows)]
mod install {
    use crate::platform::windows::process_token::require_standard_token_for_tools;
    use std::env;
    use std::path::PathBuf;
    use std::process::Stdio;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use windows::Win32::System::Threading::CREATE_NO_WINDOW;

    // The full gyan.dev build. It includes ffprobe, which conversion uses when present.
    const PACKAGE_ID: &str = "Gyan.FFmpeg";
    // A slow connection can take a while; past this the install is treated as stuck.
    const TIMEOUT: Duration = Duration::from_secs(15 * 60);

    static INSTALLING: AtomicBool = AtomicBool::new(false);

    // Clears the in-progress flag however the install ends.
    struct InstallGuard;

    impl Drop for InstallGuard {
        fn drop(&mut self) {
            INSTALLING.store(false, Ordering::SeqCst);
        }
    }

    pub(super) fn is_available() -> bool {
        require_standard_token_for_tools().is_ok() && winget_path().is_some()
    }

    // winget ships as an app execution alias. That is a reparse point `is_file` can't
    // follow, so its presence is checked without following it.
    fn winget_path() -> Option<PathBuf> {
        let alias = env::var_os("LOCALAPPDATA").map(|dir| {
            PathBuf::from(dir)
                .join("Microsoft")
                .join("WindowsApps")
                .join("winget.exe")
        });
        let on_path = env::var_os("PATH")
            .map(|path| env::split_paths(&path).collect::<Vec<_>>())
            .unwrap_or_default()
            .into_iter()
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join("winget.exe"));
        alias
            .into_iter()
            .chain(on_path)
            .find(|path| std::fs::symlink_metadata(path).is_ok())
    }

    pub(super) async fn run() -> Result<(), String> {
        require_standard_token_for_tools()?;
        let winget = winget_path().ok_or("winget isn't available on this computer.")?;
        if INSTALLING.swap(true, Ordering::SeqCst) {
            return Err("FFmpeg is already being installed.".into());
        }
        let _guard = InstallGuard;

        let mut command = tokio::process::Command::new(winget);
        command
            .args([
                "install",
                "--id",
                PACKAGE_ID,
                "--exact",
                "--source",
                "winget",
                "--silent",
                "--disable-interactivity",
                "--accept-package-agreements",
                "--accept-source-agreements",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW.0)
            .kill_on_drop(true);
        let output = tokio::time::timeout(TIMEOUT, command.output())
            .await
            .map_err(|_| "Installing FFmpeg took too long and was stopped.".to_string())?
            .map_err(|error| format!("Couldn't start winget: {error}"))?;
        if output.status.success() {
            return Ok(());
        }
        let code = output.status.code().map_or_else(
            || "no exit code".into(),
            |code| format!("{:#010X}", code as u32),
        );
        let detail = last_lines(&output.stdout, &output.stderr);
        crate::app_log!("[ffmpeg] winget install failed ({code}): {detail}");
        Err(format!("winget couldn't install FFmpeg ({code}). {detail}")
            .trim_end()
            .to_string())
    }

    // winget prints progress bars and spinners. Keep the last few lines of real text.
    fn last_lines(stdout: &[u8], stderr: &[u8]) -> String {
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(stdout),
            String::from_utf8_lossy(stderr)
        );
        let lines: Vec<&str> = text
            .split(['\r', '\n'])
            .map(str::trim)
            .filter(|line| line.chars().filter(|c| c.is_alphabetic()).count() >= 3)
            .filter(|line| !line.contains(['█', '▒']))
            .collect();
        lines[lines.len().saturating_sub(3)..].join(" ")
    }

    #[cfg(test)]
    mod tests {
        use super::last_lines;

        #[test]
        fn keeps_the_last_lines_of_text_and_drops_progress() {
            let stdout = "Found FFmpeg [Gyan.FFmpeg]\r\n  ██████▒▒▒  10 MB / 20 MB\r\n-\r\\\r\nDownloading\nInstaller hash does not match.\r\n";
            assert_eq!(
                last_lines(stdout.as_bytes(), b""),
                "Found FFmpeg [Gyan.FFmpeg] Downloading Installer hash does not match."
            );
        }
    }
}

#[cfg(not(windows))]
mod install {
    pub(super) fn is_available() -> bool {
        false
    }

    pub(super) async fn run() -> Result<(), String> {
        Err("Installing FFmpeg is only supported on Windows.".into())
    }
}
