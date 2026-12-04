// Full-window fallback after the interface fails to render. The window has no system
// frame, so it offers its own close button, and the whole screen can drag the window.
import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { describeError } from "@/lib/errorReporting";
import { getLogFolder } from "@/api/diagnostics";
import { openPath } from "@/api/opener";

type AppCrashScreenProps = { error: Error };

export const AppCrashScreen = ({ error }: AppCrashScreenProps) => {
  const [copied, setCopied] = useState(false);
  const copyDetails = () => {
    void navigator.clipboard.writeText(describeError(error)).then(() => setCopied(true), () => {});
  };
  const openLogs = () => { void getLogFolder().then(openPath).catch(() => {}); };
  const close = () => { void getCurrentWindow().destroy(); };

  return (
    <div className="app-crash" role="alert" data-tauri-drag-region>
      <div className="app-crash-panel">
        <h1 className="app-crash-title">Stratum ran into a problem</h1>
        <p className="app-crash-text">
          The window couldn't be drawn. Your files aren't affected. Reloading usually fixes this,
          and the details are saved in the log.
        </p>
        <pre className="app-crash-details">{error.message || String(error)}</pre>
        <div className="app-crash-actions">
          <button type="button" className="btn ghost" onClick={close}>Close Stratum</button>
          <button type="button" className="btn ghost" onClick={openLogs}>Open log folder</button>
          <button type="button" className="btn ghost" onClick={copyDetails}>{copied ? "Copied" : "Copy details"}</button>
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload</button>
        </div>
      </div>
    </div>
  );
};
