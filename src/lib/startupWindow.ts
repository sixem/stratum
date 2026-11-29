// Reveal the initialized window once, even when React mounts twice in development.
import { getCurrentWindow } from "@tauri-apps/api/window";

let revealPromise: Promise<void> | undefined;

export function revealStartupWindow() {
  if (!("__TAURI_INTERNALS__" in window)) return Promise.resolve();
  if (revealPromise) return revealPromise;
  revealPromise = (async () => {
    document.documentElement.dataset.startup = "pending";
    document.querySelector(".app-shell")?.getBoundingClientRect();
    // Hidden WebViews can suspend animation frames, so do not wait indefinitely.
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 100);
      window.requestAnimationFrame(() => { window.clearTimeout(timer); resolve(); });
    });
    await getCurrentWindow().show();
    document.documentElement.dataset.startup = "entering";
    window.setTimeout(() => { delete document.documentElement.dataset.startup; }, 250);
  })().catch((error) => {
    delete document.documentElement.dataset.startup;
    console.warn("Couldn't show the app window", error);
    // Native startup has a separate fallback if the WebView cannot show it.
  });
  return revealPromise;
}
