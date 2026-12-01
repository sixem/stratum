// Verify name snapshot reuse follows the active watch and refresh lifecycle.
import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { useDirectoryLoader } from "@/hooks/domain/filesystem/useDirectoryLoader";
import { useStatusLabels } from "@/hooks/domain/metadata/useStatusLabels";
import { directoryWatchToken, markDirectoryWatchFailed, noteDirectoryWatchChange,
  setDirectoryWatchListener, useDirectoryWatchRecovery } from "@/hooks/domain/filesystem/useDirectoryWatchRecovery";
import type { FileEntry, ListDirOptions, SortState } from "@/types";

const path = "C:\\fixture";
const sort: SortState = { key: "name", dir: "asc" };
const entry = (name: string): FileEntry => ({ name, path: `${path}\\${name}`, isDir: false, size: null, modified: null });
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
async function wait(condition: () => unknown, message: string) {
  for (let i = 0; i < 100; i++) { if (condition()) return; await pause(); }
  throw new Error(message);
}
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const noop = () => {};
const debug = Object.assign(noop, { enabled: false });
const restore = () => 0;
let loader: ReturnType<typeof useDirectoryLoader>;

function Fixture() {
  const loadIdRef = useRef(0);
  useDirectoryWatchRecovery({ enabled: true, pane: "main", sharesWatch: false, path, refreshFolder: noop });
  loader = useDirectoryLoader({ pane: "main", loadIdRef, primeEntryMeta: noop, setMetaListingPending: noop,
    reportError: noop, getRestoreRevision: restore, log: debug, perf: debug });
  const { countLabel } = useStatusLabels({ ...loader, visibleCount: loader.entries.length,
    isFiltered: false, selected: new Set(), entryMeta: new Map() });
  return <><output>{loader.entries.map(item => item.name).join()}</output><span>{countLabel}</span></>;
}

async function run() {
  const calls: ListDirOptions[] = [];
  let releaseRace: ((result: object) => void) | undefined;
  const fresh = { entries: [entry("fresh")], totalCount: 2, unsupportedNameCount: 1, parentPath: "C:\\" };
  mockWindows("main");
  mockIPC((command, args) => {
    if (command === "list_dir_with_parent") {
      const options = args.options as ListDirOptions;
      calls.push(options);
      if (options.search === "race" && options.snapshotGeneration !== undefined) {
        return new Promise(resolve => { releaseRace = resolve; });
      }
      return fresh;
    }
    return null;
  }, { shouldMockEvents: true });
  setDirectoryWatchListener("main", "changed", true);
  setDirectoryWatchListener("main", "renamed", true);
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<Fixture />));
  await wait(() => directoryWatchToken("main", path), "Watch did not become ready");
  const load = (search: string, force = false) => loader.loadDir(path,
    { sort, search, force, silent: search !== "", reuseNameSnapshot: !force });

  await load("");
  const first = calls.at(-1)!;
  check(first.captureNameSnapshot && first.snapshotGeneration === undefined, "Initial listing did not capture a snapshot");
  await load("alpha");
  check(calls.at(-1)?.snapshotGeneration === first.generation, "Name search did not reuse the complete listing");

  noteDirectoryWatchChange(path);
  await load("beta");
  const changed = calls.at(-1)!;
  check(changed.snapshotGeneration === undefined && changed.captureNameSnapshot, "A changed folder reused stale data");
  await load("gamma");
  check(calls.at(-1)?.snapshotGeneration === changed.generation, "A fresh listing did not establish a new snapshot");

  const running = load("race");
  await wait(() => releaseRace, "Cached request did not start");
  noteDirectoryWatchChange(path);
  releaseRace!({ entries: [entry("stale")], totalCount: 1, parentPath: "C:\\" });
  await running;
  const retry = calls.at(-1)!;
  check(retry.search === "race" && retry.snapshotGeneration === undefined && !retry.captureNameSnapshot,
    "A watch event during snapshot filtering did not trigger a fresh scan");
  await pause();
  check(document.querySelector("output")?.textContent === "fresh", "A stale snapshot was displayed");
  check(document.querySelector("span")?.textContent?.includes("1 hidden (unsupported filename)"),
    "The listing lost its unsupported filename count");

  await load("", true);
  const refreshed = calls.at(-1)!;
  await load("delta");
  check(calls.at(-1)?.snapshotGeneration === refreshed.generation, "Explicit refresh did not replace the snapshot");
  setDirectoryWatchListener("main", "changed", false);
  await load("listener-off");
  check(calls.at(-1)?.snapshotGeneration === undefined && !calls.at(-1)?.captureNameSnapshot,
    "Search reused a snapshot without a working event listener");
  setDirectoryWatchListener("main", "changed", true);
  await load("listener-on");
  const reconnected = calls.at(-1)!;
  check(reconnected.snapshotGeneration === undefined && reconnected.captureNameSnapshot,
    "A restored listener did not establish a fresh snapshot");
  await load("after-reconnect");
  check(calls.at(-1)?.snapshotGeneration === reconnected.generation, "Search did not reuse the new snapshot");
  markDirectoryWatchFailed("main", path);
  await load("epsilon");
  check(calls.at(-1)?.snapshotGeneration === undefined && !calls.at(-1)?.captureNameSnapshot,
    "Search used a snapshot after the watch failed");
  root.unmount();
  setDirectoryWatchListener("main", "changed", false);
  setDirectoryWatchListener("main", "renamed", false);
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
