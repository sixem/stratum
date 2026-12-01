// Exercise the indexed list's cache hits, shared jobs, scrolling and stale responses.
import { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { IndexedSearchResultsList } from "@/components/overlay/indexedSearchModal/IndexedSearchResultsList";
import type { IndexedPathMatch, ThumbnailHit, ThumbnailRequest, ThumbnailRequestOptions, ThumbnailScope } from "@/types";
import "@/styles/app.scss";

const wait = (ms = 35) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate: () => unknown, message: string) {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await wait(); }
  throw new Error(message);
}
const noop = () => {};
const results: IndexedPathMatch[] = [
  { path: "C:\\test\\hero.jpg", name: "hero.jpg", kind: "file", sizeBytes: 5 },
  { path: "C:\\test\\folder", name: "folder", kind: "directory" },
  { path: "C:\\test\\notes.txt", name: "notes.txt", kind: "file", sizeBytes: 5 },
  { path: "C:\\test\\clip.mp4", name: "clip.mp4", kind: "file", sizeBytes: 5 },
  ...Array.from({ length: 55 }, (_, index) => ({ path: `C:\\test\\item${index}.jpg`,
    name: `item${index}.jpg`, kind: "file" as const, sizeBytes: 5 })),
];
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const calls: { requests: ThumbnailRequest[]; scope: ThumbnailScope; key: string }[] = [];
const closed: ThumbnailScope[] = [];
let generation = 0;
let videoReady = false;
let holdNext = false;
let releaseOld: (() => void) | undefined;
let setQuery: (query: string) => void;
let setVisible: (visible: boolean) => void;
let setEnabled: (enabled: boolean) => void;

function Fixture() {
  const viewport = useRef<HTMLDivElement>(null);
  const [query, updateQuery] = useState("first");
  const [visible, updateVisible] = useState(true);
  const [enabled, updateEnabled] = useState(true);
  setQuery = updateQuery; setVisible = updateVisible; setEnabled = updateEnabled;
  const options = useMemo<ThumbnailRequestOptions>(() => ({ size: 128, quality: 80, format: "webp",
    allowVideos: true, allowSvgs: true, darkSvgPreviews: false, cacheMb: 64 }), []);
  return <div className="indexed-search-panel" style={{ width: 700, height: 260, opacity: 1 }}>
    <IndexedSearchResultsList catalogPending={false} hasMore={false} loadingMore={false} loadMore={noop}
      onOpenResult={noop} onOpenContextMenu={noop} onPreviewPress={() => false} onResultKeyDown={noop}
      onSelectResult={noop} onSelectResultForCopy={noop} registerResultRow={noop} results={results}
      resultsError={null} pageError={null} refreshError={null} refreshing={false} resultsUpdated={false}
      refreshResults={noop} resultsViewportRef={viewport} searching={false} selectedResultIndex={0}
      copyPaths={null} trimmedQuery={query} visible={visible} thumbnailsEnabled={enabled}
      thumbnailOptions={options} thumbnailOptionsKey="fixture-options" thumbnailResetKey="fixture-reset" />
  </div>;
}

async function run() {
  // Headless virtual time does not reliably produce animation frames.
  window.requestAnimationFrame = callback => window.setTimeout(() => callback(performance.now()), 16);
  window.cancelAnimationFrame = id => window.clearTimeout(id);
  mockIPC((command, args: any) => {
    if (command === "open_thumbnail_scope") return { view: args.view, generation: ++generation };
    if (command === "close_thumbnail_scope") { closed.push(args.scope); return; }
    if (command === "request_thumbnails") {
      const request = { requests: args.requests as ThumbnailRequest[], scope: args.scope as ThumbnailScope, key: args.key as string };
      calls.push(request);
      const hits = (suffix: string): ThumbnailHit[] => request.requests
        .filter(item => !item.path.endsWith(".mp4") || videoReady)
        .map(item => ({ path: item.path, thumbPath: suffix, key: request.key, signature: item.signature }));
      if (holdNext) {
        holdNext = false;
        return new Promise(resolve => { releaseOld = () => resolve(hits("old")); });
      }
      return hits("fresh");
    }
    return [];
  }, { shouldMockEvents: true });
  window.__TAURI_INTERNALS__.convertFileSrc = (path: string) => `${png}#${path}`;
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<Fixture />));
  await until(() => calls.length > 0, "Visible thumbnail request was not sent");
  check(calls[0].scope.view === "indexed", "Search did not get its own thumbnail scope");
  check(calls[0].requests.some(item => item.path.endsWith("hero.jpg")), "Visible image was not requested");
  check(calls[0].requests.some(item => item.path.endsWith("clip.mp4")), "Visible video was not requested");
  check(calls[0].requests.every(item => item.size === null && item.modified === null), "Search must verify current metadata");
  check(!calls[0].requests.some(item => item.path.endsWith("notes.txt") || item.path.endsWith("folder")),
    "Non-media results should keep their icons");
  check(calls[0].requests.length < results.length / 2, "Offscreen results should not be requested");
  const row = (path: string) => document.querySelector<HTMLElement>(`.indexed-search-result[data-path="${CSS.escape(path)}"]`);
  await until(() => row(results[0].path)?.querySelector('.indexed-search-result-thumb[data-ready="true"]'),
    "Cached thumbnail did not load");
  const imageIcon = row(results[0].path)!.querySelector(".indexed-search-result-icon > svg")!;
  check(getComputedStyle(imageIcon).opacity === "0", "The fallback icon is visible through the thumbnail");
  check(row(results[0].path)!.getBoundingClientRect().height === 48, "Thumbnails changed result-row height");
  check(!row(results[1].path)?.querySelector("img") && !row(results[2].path)?.querySelector("img"),
    "Folders and unsupported files lost their icons");

  const video = calls[0].requests.find(item => item.path.endsWith("clip.mp4"))!;
  videoReady = true;
  await emit("thumb_ready", { path: video.path, scope: { view: "main", generation: 1 }, thumbPath: "other", key: "another-view", signature: "other-view" });
  await emit("thumb_ready", { path: video.path, scope: calls[0].scope, thumbPath: "shared", key: calls[0].key, signature: video.signature });
  await until(() => row(video.path)?.querySelector("img"), "Shared completion did not reach search");
  check(calls.filter(call => call.requests.some(item => item.path === video.path)).length === 1,
    "Search requested the shared render twice");

  const viewport = document.querySelector<HTMLElement>(".indexed-search-scroll .scroll-area-viewport")!;
  const oldScope = calls.at(-1)!.scope;
  viewport.scrollTop = 51 * 25;
  viewport.dispatchEvent(new Event("scroll"));
  await until(() => calls.some(call => call.requests.some(item => item.path.includes("item2"))), "Scrolling did not request the new visible rows");
  await until(() => closed.some(scope => scope.generation === oldScope.generation), "Scrolling did not retire the old scope");

  holdNext = true;
  flushSync(() => setQuery("older"));
  await until(() => releaseOld, "Old query did not start its thumbnail request");
  const previousCalls = calls.length;
  flushSync(() => setQuery("newer"));
  await until(() => calls.length > previousCalls, "New query did not start its own request");
  releaseOld!();
  await wait(250);
  for (const image of document.querySelectorAll<HTMLImageElement>(".indexed-search-result-thumb")) {
    check(!image.src.endsWith("#old"), "A stale query published an old thumbnail");
  }
  const count = calls.length;
  flushSync(() => setVisible(false));
  await wait(200);
  check(calls.length === count && closed.length > 1, "Hiding search should stop its thumbnail scope");
  flushSync(() => { setVisible(true); setEnabled(false); });
  await wait(200);
  check(!document.querySelector(".indexed-search-result-thumb"), "Disabled thumbnails should fall back to icons");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
