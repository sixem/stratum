// Exercise visible thumbnail requests against a slow cache lookup and a pane switch.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { useThumbnailScope } from "@/hooks/domain/metadata/useThumbnailScope";
import { useThumbnails } from "@/hooks/domain/metadata/useThumbnails";
import type { ThumbnailRequest, ThumbnailSource, ThumbnailRequestOptions, ThumbnailScope } from "@/types";

const options: ThumbnailRequestOptions = { size: 128, quality: 80, format: "webp", allowVideos: false,
  allowSvgs: false, darkSvgPreviews: false, cacheMb: 64 };
const entries = (extension: string, length: number) => Array.from({ length }, (_, i) => ({
  path: `C:\\photos\\${i}.${extension}`, size: 12, modified: 34,
}));
let request: (items: ThumbnailRequest[]) => void;
let previews: ThumbnailSource;
function Fixture({ folder }: { folder: string }) {
  const thumbs = useThumbnails(options, true);
  previews = thumbs.thumbnails;
  request = useThumbnailScope("main", folder, true, thumbs.requestThumbnails);
  return null;
}

function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
async function until(predicate: () => unknown, message: string) {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await pause(); }
  throw Error(message);
}

async function run() {
  let hold = false, miss = false, generation = 0, inFlight = 0, maxInFlight = 0;
  let release: (() => void) | null = null;
  const calls: { requests: ThumbnailRequest[]; scope: ThumbnailScope }[] = [];
  mockIPC(async (command, args: any) => {
    if (command === "open_thumbnail_scope") return { view: args.view, generation: ++generation };
    if (command !== "request_thumbnails") return [];
    const { requests, scope } = args as typeof calls[number];
    calls.push({ requests, scope });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (hold) {
      hold = false;
      await new Promise<void>(resolve => { release = resolve; });
    }
    inFlight--;
    if (miss) { miss = false; return []; }
    return requests.map(({ path, signature }) => ({ path, thumbPath: path + ".webp", key: args.key, signature }));
  }, { shouldMockEvents: true });
  mockConvertFileSrc("windows");
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<Fixture folder="first" />));

  const photos = entries("JPG", 30);
  request([...entries("txt", 120), ...entries("mp4", 5), ...entries("svg", 5), ...photos]);
  await until(() => previews.getSnapshot().has(photos[29].path), "The last JPEG was never loaded");
  check(calls.length === 1 && calls[0].requests.length === 30, "Unsupported or disabled files occupied the batch");

  const series = entries("png", 265);
  hold = true; miss = true;
  request(series);
  await until(() => release, "The first full batch never arrived");
  const added = entries("gif", 6);
  request([...series, ...added]);
  await pause();
  check(maxInFlight === 1, "Overlapping calls started concurrent lookups in one scope");
  release!(); release = null;
  await until(() => previews.getSnapshot().has(added[5].path), "Later rows stalled after a cache miss");
  const batches = calls.slice(1);
  const submitted = batches.flatMap(batch => batch.requests.map(item => item.path));
  check(batches.every(batch => batch.requests.length <= 120) && new Set(submitted).size === 271 &&
    submitted.length === 271, "Visible paths were duplicated, dropped or sent in an oversized batch");

  const obsolete = entries("bmp", 241);
  hold = true;
  request(obsolete);
  await until(() => release, "The old folder never started");
  const lastOld = calls.length;
  flushSync(() => root.render(<Fixture folder="second" />));
  request(entries("tiff", 1));
  await until(() => previews.getSnapshot().has(entries("tiff", 1)[0].path), "New folder waited for the old one");
  release!();
  await pause();
  check(calls.length === lastOld + 1 && !previews.getSnapshot().has(obsolete[0].path),
    "An obsolete visit continued its batches or published a stale cache hit");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
