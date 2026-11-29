// The drive bar and search dialog must reflect the same index snapshot.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { DrivePicker } from "@/components/navigation/DrivePicker";
import { IndexedSearchDriveList } from "@/components/overlay/indexedSearchModal/IndexedSearchDriveList";
import { useIndexedSearchStatus } from "@/components/overlay/indexedSearchModal/useIndexedSearchStatus";
import { useFsBootstrap } from "@/hooks/domain/filesystem/useFsBootstrap";
import { refreshIndexedSearchStatus, refreshIndexedSearchStatusAfterChange } from "@/modules/indexedSearchStatus";
import { useSettingsStore } from "@/modules/settings.store";
import "@/styles/app.scss";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const reportError = () => {};
const onSelect = () => {};
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
async function waitFor(condition: () => unknown, message: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await sleep(25);
  }
  throw new Error(message);
}

async function run() {
  let state: "ready" | "stale" = "ready";
  let driveCalls = 0;
  let holdNext = false;
  let releaseHeld: (() => void) | undefined;
  mockIPC(command => {
    if (command === "get_places") return [];
    if (command === "list_drives") return ["C:\\"];
    if (command === "list_drive_info") return [{ path: "C:\\", total: 100, free: 50 }];
    if (command === "get_indexed_search_status") return { state: "idle", startedAt: 0, lastUpdatedAt: 0,
      driveCount: 1, indexableDriveCount: 1, catalogRevision: 1 };
    if (command === "list_indexed_drive_statuses") {
      driveCalls++;
      const result = [{ drivePath: "C:\\", filesystem: "NTFS", state, indexable: true, searchable: true }];
      if (holdNext) {
        holdNext = false;
        return new Promise(resolve => { releaseHeld = () => resolve(result); });
      }
      return result;
    }
    return null;
  });
  useSettingsStore.setState({ indexedSearchEnabled: true });
  function Fixture() {
    const [open, setOpen] = useState(false);
    const shell = useFsBootstrap({ reportError });
    const modal = useIndexedSearchStatus(open);
    return <>
      <button id="toggle" onClick={() => setOpen(value => !value)}>Toggle search</button>
      <DrivePicker activePath="C:\\" drives={shell.drives} drivesLoading={!shell.drivesLoaded}
        driveInfo={shell.driveInfo} indexedSearchState={shell.indexedSearchStatus?.state} onSelect={onSelect} />
      {open && <IndexedSearchDriveList driveStatuses={modal.driveStatuses} selectedDrivePath={undefined}
        checkingIndex={false} onSelectDrive={onSelect} />}
    </>;
  }
  const root = createRoot(document.getElementById("root")!);
  root.render(<Fixture />);
  const bar = () => document.querySelector(".drive-picker-status")?.getAttribute("data-state");
  const modal = () => document.querySelector(".indexed-search-drive-state")?.getAttribute("data-state");
  await waitFor(() => bar() === "ready", "Drive bar did not load the initial status");
  state = "stale";
  document.getElementById("toggle")!.click();
  await waitFor(() => bar() === "stale" && modal() === "stale", "Search and drive bar did not update together");
  state = "ready";
  await refreshIndexedSearchStatus();
  await waitFor(() => bar() === "ready" && modal() === "ready", "Ready status did not reach both views");
  holdNext = true;
  const first = refreshIndexedSearchStatus();
  check(first === refreshIndexedSearchStatus(), "Simultaneous refreshes were not coalesced");
  await waitFor(() => releaseHeld, "The test snapshot was not held");
  state = "stale";
  const afterChange = refreshIndexedSearchStatusAfterChange();
  releaseHeld!();
  await Promise.all([first, afterChange]);
  await waitFor(() => bar() === "stale" && modal() === "stale", "A pre-change snapshot overwrote the latest status");
  document.getElementById("toggle")!.click();
  await sleep(100);
  state = "ready";
  const before = driveCalls;
  await sleep(15_200);
  check(driveCalls > before && bar() === "ready", "The idle drive bar did not refresh");
  root.unmount();
}
run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
