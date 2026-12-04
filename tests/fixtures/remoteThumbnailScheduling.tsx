// Exercise real view queues and shared image requests with controllable SFTP replies.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useRef } from "react";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useRemoteThumbnails } from "@/components/remote/useRemoteThumbnails";
import { clearRemoteThumbnailMemory, getRemoteThumbnail } from "@/components/remote/remoteThumbnailCache";
import { QuickPreviewStrip } from "@/components/preview/QuickPreviewStrip";
import type { RemoteEntry } from "@/components/remote/remoteDirectory";
import { useVirtualRange } from "@/hooks/perf/scroll/useVirtualRange";
import { useSettingsStore } from "@/modules/settings.store";
import { staticLookupSource } from "@/lib/lookupStore";
import "@/styles/app.scss";

const wait = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const image = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
const entry = (name: string): RemoteEntry => ({ name, path: `/${name}`, isDir: false, size: 100, modified: 1 });
const first = entry("first.jpg"), old = entry("old.jpg"), current = entry("current.jpg");

function Pane({ name, entries }: { name: string; entries: RemoteEntry[] }) {
  const preview = useRemoteThumbnails("host", 1, entries, true);
  return <div data-pane={name}>{entries.map(item => <span key={item.path}>{preview(item) ?? "waiting"}</span>)}</div>;
}

function Viewport() {
  const element = useRef<HTMLDivElement>(null);
  const range = useVirtualRange(element, 20, 20, 3);
  return <div ref={element} data-viewport style={{ height: 40, width: 100, overflow: "auto" }}>
    <div style={{ height: 400 }}><output>{[range.startIndex, range.endIndex, range.visibleStartIndex, range.visibleEndIndex].join(",")}</output></div>
  </div>;
}

async function run() {
  type Pending = { id: string; path: string; resolve: (value: string | null) => void };
  const pending: Pending[] = [];
  const cancelled: string[] = [];
  let nextId = 0;
  mockIPC((command, args) => {
    if (command === "remote_begin_thumbnail") return String(++nextId);
    if (command === "remote_cancel_thumbnail") { cancelled.push(args.requestId as string); return null; }
    if (command === "remote_thumbnail") return new Promise<string | null>(resolve => {
      pending.push({ id: args.requestId as string, path: args.path as string, resolve });
    });
    return null;
  });
  clearRemoteThumbnailMemory();
  const root = createRoot(document.getElementById("root")!);
  const render = (left: RemoteEntry[], right?: RemoteEntry[]) => flushSync(() => root.render(<>
    <Pane name="left" entries={left} />{right && <Pane name="right" entries={right} />}
  </>));
  const content = (name: string) => document.querySelector(`[data-pane="${name}"]`)?.textContent;

  render([first], [first]);
  await wait();
  check(pending.length === 1, "Two panes did not share the thumbnail request");
  render([], [first]);
  await wait();
  check(cancelled.length === 0, "A request was cancelled while another pane needed it");
  pending[0].resolve(image);
  await wait();
  check(content("right") === image, "The remaining pane did not receive its shared preview");

  render([old]);
  await wait();
  const obsolete = pending.find(request => request.path === old.path);
  check(obsolete, "The old viewport did not request a preview");
  render([current]);
  await wait();
  check(cancelled.includes(obsolete.id), "Leaving the viewport did not cancel the old request");
  const visible = pending.find(request => request.path === current.path);
  check(visible, "The new viewport waited for an obsolete response");
  obsolete.resolve(image);
  await wait();
  check(!getRemoteThumbnail("host", 1, old), "An aborted request populated the cache after completion");
  check(content("left") === "waiting", "An obsolete preview appeared in the new viewport");

  render([old]);
  await wait();
  check(cancelled.includes(visible.id), "The previous viewport request was not cancelled");
  const reacquired = pending.filter(request => request.path === old.path);
  check(reacquired.length === 2, "An abandoned preview could not be requested again");
  reacquired[1].resolve(image);
  await wait();
  check(content("left") === image, "The reacquired preview did not appear");

  render([current]);
  await wait();
  const beforeClear = pending.filter(request => request.path === current.path).at(-1);
  check(beforeClear && beforeClear !== visible, "The current preview was not reacquired");
  clearRemoteThumbnailMemory();
  await wait();
  check(cancelled.includes(beforeClear.id), "Clearing the cache did not cancel pending work");
  const afterClear = pending.filter(request => request.path === current.path).at(-1);
  check(afterClear && afterClear !== beforeClear, "The visible preview did not restart after clearing");
  beforeClear.resolve(image);
  await wait();
  check(!getRemoteThumbnail("host", 1, current), "A cleared request populated the new cache");
  afterClear.resolve(image);
  await wait();
  check(content("left") === image, "The restarted preview did not appear");

  const originalAnimationFrame = window.requestAnimationFrame;
  const originalCancelAnimationFrame = window.cancelAnimationFrame;
  window.requestAnimationFrame = callback => window.setTimeout(() => callback(performance.now()), 0);
  window.cancelAnimationFrame = id => window.clearTimeout(id);
  try {
    flushSync(() => root.render(<Viewport />));
    await wait();
    const viewport = document.querySelector<HTMLDivElement>("[data-viewport]");
    check(viewport?.querySelector("output")?.textContent === "0,5,0,2", "Initial viewport included overscan");
    viewport.scrollTop = 100;
    check(viewport.scrollTop === 100, "The test viewport did not scroll");
    viewport.dispatchEvent(new Event("scroll"));
    await wait();
    const scrolled = viewport.querySelector("output")?.textContent;
    check(scrolled === "2,10,5,7", `Scrolling did not distinguish viewport rows from overscan: ${scrolled}`);

    clearRemoteThumbnailMemory();
    useSettingsStore.setState({ remoteThumbnails: true, remoteVideoThumbnails: false });
    const gallery = Array.from({ length: 20 }, (_, index) => entry(`gallery-${index}.jpg`));
    flushSync(() => root.render(<div style={{ height: 144, width: 200 }}><QuickPreviewStrip
      remote={{ profileId: "host", sessionId: 1 }} open items={gallery} activeIndex={-1}
      entryMeta={new Map()} thumbnails={staticLookupSource(new Map<string, string>())} thumbnailsEnabled={false}
      onRequestMeta={async () => []} onRequestThumbs={() => {}} onSelect={() => {}} />
    </div>));
    await wait();
    const strip = document.querySelector<HTMLDivElement>(".quick-preview-strip");
    check(strip && strip.clientHeight === 144, "The gallery strip did not have the expected viewport");
    const firstGallery = pending.filter(request => request.path === "/gallery-0.jpg").at(-1);
    check(firstGallery, "The gallery did not request its first visible thumbnail");
    strip.scrollTop = 5 * 72;
    check(strip.scrollTop === 5 * 72, "The gallery strip did not scroll");
    strip.dispatchEvent(new Event("scroll"));
    await wait();
    check(cancelled.includes(firstGallery.id), "The gallery did not cancel its offscreen thumbnail");
    check(pending.some(request => request.path === "/gallery-5.jpg"), "An overscan item ran before the visible gallery row");
    root.unmount();
  } finally {
    window.requestAnimationFrame = originalAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;
  }
  clearRemoteThumbnailMemory();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
