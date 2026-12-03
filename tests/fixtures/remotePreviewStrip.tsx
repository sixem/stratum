// The gallery should reuse grid video thumbnails and request visible uncached ones.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import { QuickPreviewStrip } from "@/components/preview/QuickPreviewStrip";
import { clearRemoteThumbnailMemory, requestRemoteThumbnail } from "@/components/remote/remoteThumbnailCache";
import { useSettingsStore } from "@/modules/settings.store";
import { staticLookupSource } from "@/lib/lookupStore";
import "@/styles/app.scss";

const wait = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

async function run() {
  const image = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
  const first = { name: "first.mp4", path: "/first.mp4", isDir: false, size: 100, modified: 1 };
  const second = { name: "second.mkv", path: "/second.mkv", isDir: false, size: 200, modified: 2 };
  const requested: string[] = [];
  mockIPC((command, args) => {
    if (command === "prepare_remote_video_thumbnail") { requested.push(args.path as string); return { cached: image, token: null }; }
    return null;
  });
  useSettingsStore.setState({ remoteThumbnails: false, remoteVideoThumbnails: true });
  await requestRemoteThumbnail("host", 1, first, new AbortController().signal);
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<QuickPreviewStrip remote={{ profileId: "host", sessionId: 1 }} open
    items={[first, second]} activeIndex={0} entryMeta={new Map()} thumbnails={staticLookupSource(new Map<string, string>())} thumbnailsEnabled={false}
    onRequestMeta={async () => []} onRequestThumbs={() => {}} onSelect={() => {}} />));
  await wait(500);
  check(document.querySelectorAll(".quick-preview-strip-thumb").length === 2, "Remote video thumbnails are missing");
  check(requested.filter(path => path === first.path).length === 1, "Gallery did not reuse the grid cache");
  check(requested.filter(path => path === second.path).length === 1, "Gallery did not request the uncached video");
  flushSync(() => useSettingsStore.setState({ remoteVideoThumbnails: false }));
  await wait();
  check(document.querySelectorAll(".quick-preview-strip-thumb").length === 0, "Disabled video thumbnails remain visible");
  root.unmount();
  clearRemoteThumbnailMemory();
}
run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
