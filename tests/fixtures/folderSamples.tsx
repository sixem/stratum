// Exercise independent folder samples, retry backoff, and invalidation races.
import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useGridFolderSamples } from "@/components/explorer/fileGrid/useGridFolderSamples";
import { bumpDirectoryChildVersion, useDirectoryChildStateRevision } from "@/modules/directoryChildState";
import type { ThumbnailRequest } from "@/types";

const paths = ["slow", "fast", "stale", "retry", "throw", "empty", "changing"].map(name => `C:\\${name}`);
const calls = new Map<string, number>();
const requested: string[] = [];
let active = 0, maxActive = 0;
let finishSlow: ((result: object) => void) | undefined;
let finishStale: ((result: object) => void) | undefined;
let finishChanged: ((result: object) => void) | undefined;
let covers: ReturnType<typeof useGridFolderSamples>;
const pause = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
async function wait(condition: () => unknown, message: string) {
  for (let i = 0; i < 200; i++) { if (condition()) return; await pause(); }
  throw new Error(message);
}
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const result = (folderPath: string, name: string | null, status: "ok" | "empty" | "error" = "ok") =>
  [{ folderPath, samplePath: name ? `${folderPath}\\${name}.jpg` : null, status }];

function Fixture() {
  const [thumbs, setThumbs] = useState(new Map<string, string>());
  const revision = useDirectoryChildStateRevision();
  const onRequestThumbs = useCallback((requests: ThumbnailRequest[]) => {
    requested.push(...requests.map(item => item.path));
    setThumbs(previous => {
      const next = new Map(previous);
      requests.forEach(item => next.set(item.path, `image:${item.path}`));
      return next;
    });
  }, []);
  covers = useGridFolderSamples({ viewKey: "folder-samples", folderPaths: paths,
    interactionActive: false, loading: false, onRequestThumbs, thumbnailFolders: true,
    thumbnailSvgs: false, thumbnailVideos: false, thumbnailsEnabled: true,
    thumbSource: thumbs, directoryChildRevision: revision });
  return <output>{covers.folderThumbSource.size}</output>;
}

async function run() {
  mockIPC(async (command, args) => {
    if (command !== "list_folder_thumb_samples_batch") return [];
    const folders = args.folderPaths as string[];
    check(folders.length === 1, "A slow folder can still block another folder in the same batch");
    const folder = folders[0];
    const count = (calls.get(folder) ?? 0) + 1;
    calls.set(folder, count);
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      if (folder === paths[0]) return await new Promise(resolve => { finishSlow = resolve; });
      if (folder === paths[2] && count === 1) return await new Promise(resolve => { finishStale = resolve; });
      if (folder === paths[3] && count === 1) return result(folder, null, "error");
      if (folder === paths[4] && count === 1) throw new Error("temporary failure");
      if (folder === paths[5]) return result(folder, null, "empty");
      if (folder === paths[6] && count === 2) return await new Promise(resolve => { finishChanged = resolve; });
      return result(folder, folder === paths[2] ? "fresh" : `sample-${count}`);
    } finally { active -= 1; }
  });
  const root = createRoot(document.getElementById("root")!);
  root.render(<Fixture />);
  await wait(() => covers?.folderThumbSource.has(paths[1]) && finishSlow && finishStale, "A fast cover waited for a slow folder");
  check(!covers.folderThumbSource.has(paths[0]), "The slow request unexpectedly finished");
  check(maxActive <= 4, "Folder sampling exceeded its concurrency limit");

  bumpDirectoryChildVersion(paths[2]);
  finishStale!(result(paths[2], "outdated"));
  await wait(() => covers.folderThumbSource.get(paths[2])?.path.endsWith("fresh.jpg"), "An invalidated sample was not retried");
  check(!requested.some(path => path.endsWith("outdated.jpg")), "An outdated sample was requested as a cover");
  await wait(() => covers.folderThumbSource.has(paths[3]) && covers.folderThumbSource.has(paths[4]), "Temporary sample errors were not retried");
  check(calls.get(paths[3]) === 2 && calls.get(paths[4]) === 2, "Failed samples did not use a bounded retry");
  await wait(() => covers.folderThumbSource.has(paths[6]), "The initial changing cover did not load");
  bumpDirectoryChildVersion(paths[6]);
  await wait(() => finishChanged && !covers.folderThumbSource.has(paths[6]), "An invalidated cover remained visible");
  finishChanged!(result(paths[6], "replacement"));
  await wait(() => covers.folderThumbSource.get(paths[6])?.path.endsWith("replacement.jpg"), "The replacement cover did not load");
  await pause(700);
  check(calls.get(paths[5]) === 1, "An empty folder was retried as an error");
  finishSlow!(result(paths[0], "slow"));
  await wait(() => covers.folderThumbSource.has(paths[0]), "The slow folder did not finish");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
