// Exercise the real remote views in a disposable browser with mocked SFTP.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const edge = process.platform === "win32" && [
  join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
  join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
].find(existsSync);

const fixtures = {
  folderMap: "local and SFTP folder maps browse and restore the same visit in either pane",
  inlineRename: "committing an untouched inline rename preserves the exact name with hidden extensions",
  selectionRanges: "Shift+Arrow extends and reverses the range in both local panes and view modes",
  localMoveMenus: "Quick Move and both pane menus check the identity of case-only destinations",
  caseSensitiveFolders: "case-sensitive folder destinations and covers stay independent",
  folderSamples: "folder covers load independently and retry invalidated or failed samples",
  gridThumbnailBatches: "local thumbnail batches drain eligible paths and stop when their pane visit ends",
  gridThumbnailRetention: "both grids keep visible photos and covers, and reload evicted entries on return",
  statusbar: "footer reflects indexing, remote loading, refresh and update activity",
  indexedDriveStatus: "drive bar and indexed search share status and keep refreshing while idle",
  indexedThumbnails: "indexed rows reuse thumbnails while limiting and retiring visible requests",
  windowDragAreas: "dialog drag areas leave nearby controls interactive",
  indexedSearchCancellation: "indexed search and Quick Move independently cancel obsolete queries",
  directorySearchReuse: "local name snapshots follow watcher changes, failures and refreshes",
  interfacePolish: "refresh, pane views, drive labels, selection details and host states stay consistent",
  webhooks: "webhook settings protect credentials during export and Work can retry a failed test",
  remoteTools: "both panes inspect remote properties and Quick Move distinguishes connected hosts and sessions",
  stableBrowsing: "local and SFTP views defer offscreen removals independently in both panes, and Work retains recovery notices",
  remotePaneKeyboard: "remote breadcrumbs support keyboard shortcuts and file drops in both panes and layouts",
  remoteOpen: "SFTP opens respect confirmation settings and show responsive download progress",
  remotePreviewStrip: "SFTP gallery reuses and requests video thumbnails according to settings",
  remoteThumbnailScheduling: "SFTP previews prioritize visible items and share requests safely",
  galleryFit: "gallery fits images and videos before revealing them and supports manual zoom",
  galleryStripScroll: "the gallery keeps a dragged filmstrip in place until the selection changes",
  galleryControls: "gallery timeline focus, navigation and persistent mute work together",
  galleryRemoteReveal: "remote gallery actions reveal the correct item in an existing pane tab",
  indexedReveal: "indexed results reveal selected files in foreground and background tabs",
  startupWindow: "window startup restores size before showing and search focus stays accurate",
  settingsPills: "settings choice groups use available space without wrapping or losing alignment",
  settingsScroll: "settings content meets its edges and shows shadows only when more can be scrolled",
};
for (const [fixture, description] of Object.entries(fixtures)) test(description, {
  skip: !edge && "Microsoft Edge is not installed", timeout: 60_000,
}, async () => {
  const { createServer } = await import("vite");
  const profile = await mkdtemp(join(tmpdir(), "stratum-remote-fixture-"));
  let server;
  try {
    server = await createServer({
      cacheDir: join(profile, "vite-cache"), logLevel: "silent",
      server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, watch: { ignored: ["**"] } },
    });
    await server.listen();
    const address = server.httpServer.address();
    const url = `http://127.0.0.1:${address.port}/tests/fixtures/${fixture}.html`;
    const browser = spawn(edge, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      "--disable-background-networking", "--no-proxy-server", "--window-size=1200,1200",
      `--user-data-dir=${join(profile, "edge")}`, "--virtual-time-budget=20000", "--dump-dom", url], { stdio: ["ignore", "pipe", "pipe"] });
    let html = "", diagnostics = "";
    browser.stdout.on("data", chunk => { html += chunk.toString(); });
    browser.stderr.on("data", chunk => { diagnostics = (diagnostics + chunk.toString()).slice(-4000); });
    const timer = setTimeout(() => browser.kill(), 45_000);
    const code = await new Promise((resolveExit, reject) => {
      browser.once("error", reject);
      browser.once("close", resolveExit);
    }).finally(() => clearTimeout(timer));
    assert.equal(code, 0, `Edge failed: ${diagnostics}`);
    const result = html.match(/<html\s+[^>]*data-test-result="([^"]+)"[^>]*>/);
    assert.equal(result?.[1], "passed", `Browser fixture failed: ${result?.[0] ?? diagnostics}`);
  } finally {
    await server?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
