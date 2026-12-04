// Exercise two real grid request pipelines sharing one thumbnail cache.
import { useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { useGridThumbRequests } from "@/components/explorer/fileGrid/useGridThumbRequests";
import { useThumbnailScope } from "@/hooks/domain/metadata/useThumbnailScope";
import { useLookupSnapshot } from "@/hooks/domain/metadata/useLookupSnapshot";
import { useThumbnails } from "@/hooks/domain/metadata/useThumbnails";
import { buildEntryItems } from "@/lib/entryItems";
import type { EntryMeta, ThumbnailRequest, ThumbnailRequestOptions, ThumbnailView } from "@/types";

const options: ThumbnailRequestOptions = { size: 128, quality: 80, format: "webp", allowVideos: false,
  allowSvgs: false, darkSvgPreviews: false, cacheMb: 64 };
const folder = "C:\\Photos\\";
const mainPhoto = folder + "main.jpg", bottomPhoto = folder + "bottom.jpg";
const album = folder + "Album", cover = album + "\\cover.jpg";
const visible = (...paths: string[]) => buildEntryItems(paths.map(path => ({
  name: path.slice(path.lastIndexOf("\\") + 1), path, isDir: path === album, size: 40, modified: 10,
})), null);
const mainRows = visible(mainPhoto, album), bottomRows = visible(bottomPhoto);
const textRows = visible(folder + "notes.txt");
const metadata = new Map<string, EntryMeta>();
const requestMeta = async () => [];
type Cache = ReturnType<typeof useThumbnails>;
let cache: Cache;
let requestOther: (items: ThumbnailRequest[]) => void;

function Grid({ pane, rows, cache }: { pane: "main" | "bottom"; rows: typeof mainRows; cache: Cache }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const onRequestThumbs = useThumbnailScope(pane, folder, true, cache.requestThumbnails);
  const thumbnails = useLookupSnapshot(cache.thumbnails);
  const { folderThumbSource } = useGridThumbRequests({
    pane, viewportRef, viewKey: folder, visibleItems: rows, isResizing: false, entryMeta: metadata,
    onRequestMeta: requestMeta, thumbnailsEnabled: true, thumbnails, onRequestThumbs,
    setVisibleThumbnails: cache.setVisibleThumbnails, thumbnailAppIcons: false, thumbnailFolders: true,
    thumbnailVideos: false, thumbnailSvgs: false, loading: false,
  });
  return <div ref={viewportRef} data-pane={pane}>{folderThumbSource.get(album)?.path}</div>;
}

function Fixture({ main, bottom }: { main: typeof mainRows; bottom: boolean }) {
  cache = useThumbnails(options, true);
  requestOther = useThumbnailScope("gallery", "other", true, cache.requestThumbnails);
  return <><Grid pane="main" rows={main} cache={cache} />
    {bottom && <Grid pane="bottom" rows={bottomRows} cache={cache} />}</>;
}

async function until(condition: () => boolean, message: string) {
  for (let i = 0; i < 150; i++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(message);
}

async function run() {
  let generation = 0;
  const calls = new Map<string, number>();
  mockIPC((command, args) => {
    if (command === "open_thumbnail_scope") {
      const { view } = args as { view: ThumbnailView };
      return { view, generation: ++generation };
    }
    if (command === "list_folder_thumb_samples_batch") return [{ folderPath: album, samplePath: cover, status: "ok" }];
    if (command === "request_thumbnails") {
      const { requests, key } = args as { requests: ThumbnailRequest[]; key: string };
      return requests.map(item => {
        calls.set(item.path, (calls.get(item.path) ?? 0) + 1);
        return { path: item.path, signature: item.signature, key, thumbPath: item.path + ".webp" };
      });
    }
    return [];
  }, { shouldMockEvents: true });
  mockConvertFileSrc("windows");
  const root = createRoot(document.getElementById("root")!);
  const render = (main: typeof mainRows, bottom: boolean) => flushSync(() => root.render(<Fixture main={main} bottom={bottom} />));
  const has = (path: string) => cache.thumbnails.getSnapshot().has(path);
  const showsCover = () => document.querySelector('[data-pane="main"]')?.textContent === cover;
  render(mainRows, true);
  await until(() => has(mainPhoto) && has(bottomPhoto) && showsCover(), "Initial photos or cover did not load");

  // Worker completions for previously visited paths must not evict either visible pane.
  const background = Array.from({ length: 2048 }, (_, i) => folder + "background-" + i + ".jpg");
  await Promise.all(background.map(path => emit("thumb_ready", { scope: { view: "main", generation: 1 },
    path, key: cache.optionsKey, signature: path, thumbPath: path + ".webp",
  })));
  await until(() => has(background[2047]), "Worker completions were not published");
  if (has(background[0]) || !has(mainPhoto) || !has(bottomPhoto) || !showsCover()) {
    throw new Error("Cache pressure displaced a visible thumbnail or left the oldest background entry resident");
  }

  // Scroll past the photo and cover and close the other pane. Cached IPC hits can now evict all three.
  render(textRows, false);
  const other = background.map(path => ({ path: path + ".png", size: 1, modified: 1 }));
  requestOther(other);
  await until(() => has(other[2047].path), "Cache hits from the other view did not finish");
  if ([mainPhoto, bottomPhoto, cover].some(has)) throw new Error("An absent grid or cover still pinned its old window");

  render(mainRows, true);
  await until(() => has(mainPhoto) && has(bottomPhoto) && showsCover(), "Returning to the same rows did not reload the evicted thumbnails");
  if ([mainPhoto, bottomPhoto, cover].some(path => calls.get(path) !== 2)) {
    throw new Error("Returning photos and covers should each require one new request");
  }
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
