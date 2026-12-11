// Error log for release builds, which have no console window. Messages still go to
// stderr for development, and are appended to `logs/stratum.log` in the app's data
// folder. Past MAX_BYTES the file moves to `stratum.old.log`, so at most two are kept.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 1024 * 1024;
const FILE_NAME: &str = "stratum.log";
const OLD_FILE_NAME: &str = "stratum.old.log";

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
// One writer at a time, so lines and the size check never interleave.
static WRITER: Mutex<()> = Mutex::new(());

// Write one line to stderr and the log file. Use it through `app_log!`.
#[macro_export]
macro_rules! app_log {
    ($($arg:tt)*) => {
        $crate::app::log::write(&format!($($arg)*))
    };
}

// Set the log folder once at startup. Earlier messages reach stderr only.
pub fn init(dir: PathBuf) {
    let _ = LOG_DIR.set(dir);
    install_panic_hook();
}

// First line of each run, so a shared log can be matched to a release and Windows build.
pub fn record_startup(version: &str, windows_build: Option<u32>) {
    let windows = windows_build.map_or_else(|| "unknown".to_string(), |build| build.to_string());
    write(&format!(
        "[startup] Stratum {version} on Windows build {windows} (process {})",
        std::process::id()
    ));
}

pub fn log_dir() -> Option<&'static Path> {
    LOG_DIR.get().map(PathBuf::as_path)
}

pub fn write(message: &str) {
    eprintln!("{message}");
    let Some(dir) = LOG_DIR.get() else {
        return;
    };
    let Ok(_guard) = WRITER.lock() else {
        return;
    };
    let _ = append(dir, &format!("{} {message}", timestamp(SystemTime::now())));
}

fn append(dir: &Path, line: &str) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let path = dir.join(FILE_NAME);
    if fs::metadata(&path).is_ok_and(|meta| meta.len() >= MAX_BYTES) {
        // Replaces the previous old log.
        fs::rename(&path, dir.join(OLD_FILE_NAME))?;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(file, "{line}")
}

// Panics end up in the log too, after the default message on stderr.
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        let Some(dir) = LOG_DIR.get() else {
            return;
        };
        let location = info
            .location()
            .map(|at| format!(" at {}:{}", at.file(), at.line()))
            .unwrap_or_default();
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|text| text.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "unknown panic".into());
        if let Ok(_guard) = WRITER.lock() {
            let line = format!(
                "{} [panic] {message}{location}",
                timestamp(SystemTime::now())
            );
            let _ = append(dir, &line);
        }
    }));
}

// UTC time such as "2026-12-04T05:30:12Z", without a date library.
fn timestamp(time: SystemTime) -> String {
    let seconds = time
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn timestamps_are_utc_dates() {
        let at = |seconds| timestamp(UNIX_EPOCH + Duration::from_secs(seconds));
        assert_eq!(at(0), "1970-01-01T00:00:00Z");
        assert_eq!(at(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(at(1_796_362_212), "2026-12-04T05:30:12Z");
    }

    #[test]
    fn a_full_log_moves_aside_and_starts_again() {
        let dir = std::env::temp_dir().join(format!("stratum-log-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(FILE_NAME), vec![b'x'; MAX_BYTES as usize]).unwrap();
        append(&dir, "next").unwrap();
        assert_eq!(fs::read_to_string(dir.join(FILE_NAME)).unwrap(), "next\n");
        assert_eq!(
            fs::metadata(dir.join(OLD_FILE_NAME)).unwrap().len(),
            MAX_BYTES
        );
        fs::remove_dir_all(&dir).unwrap();
    }
}
