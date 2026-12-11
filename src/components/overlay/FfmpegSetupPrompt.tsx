// Explains that a feature needs FFmpeg and offers ways to get it: install with winget,
// open the download page, or point Stratum at an existing ffmpeg.exe. The content reads
// the FFmpeg store, so it updates in place while an install or check runs.
import { openUrl } from "@tauri-apps/plugin-opener";
import { PressButton } from "@/components/primitives/PressButton";
import { locateFfmpeg } from "@/components/settings/locateFfmpeg";
import { ensureFfmpegStatus, installFfmpegForUser, useFfmpegStore, usePromptStore } from "@/modules";
import type { PromptConfig } from "@/modules/promptStore";

// Official download page. It links the Windows builds, including gyan.dev's, which
// "Install for me" installs.
export const FFMPEG_DOWNLOAD_URL = "https://ffmpeg.org/download.html";

const openDownloadPage = () => {
  void openUrl(FFMPEG_DOWNLOAD_URL).catch(() => {
    window.open(FFMPEG_DOWNLOAD_URL, "_blank", "noreferrer");
  });
};

const FfmpegSetupContent = ({ onClose }: { onClose: () => void }) => {
  const status = useFfmpegStore((state) => state.status);
  const checking = useFfmpegStore((state) => state.checking);
  const installing = useFfmpegStore((state) => state.installing);
  const installError = useFfmpegStore((state) => state.installError);
  const busy = checking || installing;

  if (status?.available && !installing) {
    return (
      <div className="ffmpeg-setup">
        <p className="ffmpeg-setup-text">FFmpeg is ready. Video conversion is available.</p>
        {status.path && <p className="ffmpeg-setup-detail">{status.path}</p>}
        <div className="prompt-actions">
          <PressButton type="button" className="btn" onClick={onClose}>Done</PressButton>
        </div>
      </div>
    );
  }

  const locate = () => {
    void locateFfmpeg(status?.path).then((saved) => {
      if (saved) void ensureFfmpegStatus();
    });
  };

  return (
    <div className="ffmpeg-setup">
      <p className="ffmpeg-setup-text">
        Converting videos uses FFmpeg, a free media tool that isn't included with Stratum.
        Everything else, including image conversion, previews and video thumbnails, works without it.
      </p>
      {installing ? (
        <p className="ffmpeg-setup-text" role="status">
          Installing FFmpeg with winget. This can take a few minutes, and you can keep using Stratum.
        </p>
      ) : status?.canInstall ? (
        <p className="ffmpeg-setup-text">
          Install for me downloads the gyan.dev build with winget, for your Windows account only.
        </p>
      ) : null}
      {installError ? (
        <p className="ffmpeg-setup-error" role="alert">{installError}</p>
      ) : status?.message && !installing ? (
        <p className="ffmpeg-setup-detail">{status.message}</p>
      ) : null}
      <div className="prompt-actions">
        <PressButton type="button" className="btn ghost" onClick={onClose}>
          {installing ? "Hide" : "Not now"}
        </PressButton>
        <PressButton type="button" className="btn ghost" disabled={busy} onClick={locate}>Locate ffmpeg.exe…</PressButton>
        <PressButton type="button" className="btn ghost" onClick={openDownloadPage}>Download page</PressButton>
        {status?.canInstall ? (
          <PressButton type="button" className="btn" disabled={busy} onClick={() => void installFfmpegForUser()}>
            {installing ? "Installing…" : "Install for me"}
          </PressButton>
        ) : (
          <PressButton type="button" className="btn" disabled={busy} onClick={() => void ensureFfmpegStatus(true)}>
            {checking ? "Checking…" : "Check again"}
          </PressButton>
        )}
      </div>
    </div>
  );
};

let openPrompt: PromptConfig | null = null;

// Shows the dialog unless it is already open. Install progress continues if it's hidden.
export const showFfmpegSetupPrompt = () => {
  const { showPrompt, hidePrompt, prompt, pending } = usePromptStore.getState();
  if (openPrompt && (prompt === openPrompt || pending.includes(openPrompt))) return;
  const config: PromptConfig = {
    title: "FFmpeg needed",
    confirmLabel: null,
    cancelLabel: null,
    aboveOverlays: true,
    content: <FfmpegSetupContent onClose={() => hidePrompt(config)} />,
  };
  openPrompt = config;
  showPrompt(config);
  // Fill in the details if nothing has checked yet.
  void ensureFfmpegStatus();
};
