// Full-window fallback after the interface fails to render. The window has no system
// frame, so it offers its own close button, and the whole screen can drag the window.
import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { describeError } from "@/lib/errorReporting";
import { getLogFolder } from "@/api/diagnostics";
import { openPath } from "@/api/opener";
import { APP_VERSION } from "@/constants/app";
import { requestFreshStartOnce } from "@/modules/startupSession";

type AppCrashScreenProps = { error: Error; componentStack?: string };

// Text for bug reports: version, time, the error with its stack, and where it happened.
const crashReport = (error: Error, componentStack: string) => [
  `Stratum ${APP_VERSION}`,
  new Date().toISOString(),
  describeError(error),
  componentStack.trim() && `Component stack:${componentStack}`,
].filter(Boolean).join("\n\n");

export const AppCrashScreen = ({ error, componentStack = "" }: AppCrashScreenProps) => {
  const [copied, setCopied] = useState(false);
  const copyDetails = () => {
    void navigator.clipboard.writeText(crashReport(error, componentStack)).then(() => setCopied(true), () => {});
  };
  // If restored tabs cause the crash, a plain reload would hit it again.
  const reloadFresh = () => {
    requestFreshStartOnce();
    window.location.reload();
  };
  const openLogs = () => { void getLogFolder().then(openPath).catch(() => {}); };
  const close = () => { void getCurrentWindow().destroy(); };

  return (
    <div className="app-crash" role="alert" data-tauri-drag-region>
      <div className="app-crash-panel">
        <h1 className="app-crash-title">Stratum ran into a problem</h1>
        <p className="app-crash-text">
          The window couldn't be drawn. Your files aren't affected. Reloading usually fixes this,
          and the details are saved in the log. If it happens again, reload with a fresh session:
          your tabs stay available under Previous session.
        </p>
        <pre className="app-crash-details">{error.message || String(error)}</pre>
        <div className="app-crash-actions">
          <button type="button" className="btn ghost" onClick={close}>Close Stratum</button>
          <button type="button" className="btn ghost" onClick={openLogs}>Open log folder</button>
          <button type="button" className="btn ghost" onClick={copyDetails}>{copied ? "Copied" : "Copy details"}</button>
          <button type="button" className="btn ghost" onClick={reloadFresh}>Reload with a fresh session</button>
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload</button>
        </div>
      </div>
    </div>
  );
};
