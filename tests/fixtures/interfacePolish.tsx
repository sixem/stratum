// Exercise the shared view controls, refresh feedback and selection details.
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import { PathInputsBar } from "@/components/explorer/PathInputsBar";
import { ViewModeButtons } from "@/components/explorer/ViewModeButtons";
import { DrivePicker } from "@/components/navigation/DrivePicker";
import { IndexedSearchSelectionDetail } from "@/components/overlay/indexedSearchModal/IndexedSearchSelectionDetail";
import { indexedResultLookup } from "@/components/overlay/indexedSearchModal/indexedResultLookup";
import { useIndexedSearchSelection } from "@/components/overlay/indexedSearchModal/useIndexedSearchSelection";
import { RemoteHostPicker } from "@/components/remotes/RemoteHostPicker";
import { formatBytes } from "@/lib";
import { useRemoteHosts } from "@/modules/remoteHosts";
import type { IndexedPathMatch, ViewMode } from "@/types";
import "@/styles/app.scss";

const wait = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
const noop = () => {};
function check(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
async function waitFor(condition: () => unknown, message: string) {
  for (let attempt = 0; attempt < 100; attempt++) { if (condition()) return; await wait(); }
  throw new Error(message);
}

const results: IndexedPathMatch[] = [
  { path: "C:\\one.txt", name: "one.txt", kind: "file", sizeBytes: 1024 },
  { path: "C:\\two.txt", name: "two.txt", kind: "file", sizeBytes: 2048 },
];
const indexes = indexedResultLookup(new Map(results.map((result, index) => [result.path, index])), results.length);

async function run() {
  let refreshes = 0, firstRequests = 0;
  let finishSecond: (() => void) | undefined;
  mockIPC((command, args) => {
    if (command !== "stat_entries") return null;
    const path = (args.paths as string[])[0];
    if (path === results[0].path) {
      firstRequests++;
      return firstRequests === 1 ? [{ path, size: 1024, modified: 1_700_000_000_000 }]
        : new Promise(() => {});
    }
    return new Promise(resolve => { finishSecond = () => resolve([{ path, size: 2048, modified: 1_600_000_000_000 }]); });
  });
  useRemoteHosts.setState({ profiles: [{ id: "host", name: "Server", destination: "host.example", startPath: "" }],
    connections: { host: { status: "disconnected", epoch: 1 } } });

  function Fixture() {
    const [mode, setMode] = useState<ViewMode>("list");
    const [loading, setLoading] = useState(false);
    const viewport = useRef<HTMLDivElement>(null);
    const selection = useIndexedSearchSelection({ driveStatuses: [], open: true, visible: true, results,
      resultIndexes: indexes, query: "", hasMore: false, loadMore: noop, resultsViewportRef: viewport, onOpenFolder: noop });
    return <>
      <PathInputsBar path="C:\\" search="" indexedSearchEnabled={false} onPathChange={noop} onSearchChange={noop}
        onSubmit={noop} onRefresh={() => { refreshes++; }} loading={loading} />
      <button id="toggle-loading" onClick={() => setLoading(value => !value)}>Toggle loading</button>
      <nav className="bottom-pane"><div className="bottom-nav"><ViewModeButtons viewMode={mode} onChange={setMode} bottom /></div></nav>
      <div className="pathbar"><DrivePicker activePath="C:\\" drives={["C:\\", "D:\\"]} drivesLoading={false}
        driveInfo={[]} onSelect={noop} /></div>
      <div className="indexed-search-panel">
        <button id="select-first" onClick={() => selection.selectResult(results[0])}>First</button>
        <button id="select-second" onClick={() => selection.selectResult(results[1])}>Second</button>
        <IndexedSearchSelectionDetail rebuildingDrivePath={null} selectedDrive={null} selectedResult={selection.selectedResult}
          selectedResultMeta={selection.selectedResultMeta} selectionError={null} visibleDriveInfo={null}
          onOpenResult={noop} onRebuildDrive={noop} />
      </div>
      <RemoteHostPicker />
    </>;
  }
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<Fixture />));
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;

  const refresh = button('[aria-label="Refresh"]');
  flushSync(() => refresh.click());
  check(refresh.disabled && refreshes === 1, "Refresh did not show its cooldown");
  refresh.click();
  check(refreshes === 1, "Refresh repeated during cooldown");
  await wait(550);
  check(!refresh.disabled, "Refresh did not recover after the cooldown");
  flushSync(() => button("#toggle-loading").click());
  check(refresh.disabled, "Loading did not disable refresh");
  flushSync(() => button("#toggle-loading").click());

  const list = button('[aria-label="Bottom pane list view"]');
  const grid = button('[aria-label="Bottom pane thumbnails view"]');
  check(list.getAttribute("aria-pressed") === "true" && grid.getAttribute("aria-pressed") === "false", "Initial bottom pane mode is wrong");
  flushSync(() => grid.click());
  check(grid.getAttribute("aria-pressed") === "true" && list.getAttribute("aria-pressed") === "false", "Bottom pane mode did not change");

  flushSync(() => button(".drive-picker-button").click());
  const currentSize = getComputedStyle(button(".drive-picker-button")).fontSize;
  check(currentSize === getComputedStyle(button(".drive-picker-item")).fontSize, "Drive labels have different font sizes");

  await waitFor(() => firstRequests === 1 && document.querySelector(".indexed-search-selection-stat-value")?.textContent === formatBytes(1024), "First result details did not load");
  const values = () => [...document.querySelectorAll<HTMLElement>(".indexed-search-selection-stat-value")].map(item => item.textContent);
  const firstValues = values();
  flushSync(() => button("#select-second").click());
  await waitFor(() => finishSecond, "Second result metadata was not requested");
  check(values()[0] === formatBytes(2048) && values()[1] !== firstValues[1], "Previous item details leaked into the new selection");
  flushSync(() => button("#select-first").click());
  check(values().join("|") === firstValues.join("|"), "Recent details flashed while selecting the item again");
  finishSecond!(); await wait();
  check(values().join("|") === firstValues.join("|"), "A late metadata response changed the current selection");

  flushSync(() => button('[aria-label="Remote hosts"]').click());
  const row = () => document.querySelector<HTMLElement>(".remote-row")!;
  const disconnectedHeight = row().getBoundingClientRect().height;
  const state = () => document.querySelector<HTMLElement>(".remote-state")!;
  check(getComputedStyle(state()).fontWeight === "500", "Remote status weight is incorrect");
  check(parseFloat(getComputedStyle(state()).fontSize) < parseFloat(getComputedStyle(button(".remote-row .remote-action")).fontSize),
    "Remote status text is not smaller than the row controls");
  flushSync(() => useRemoteHosts.setState({ connections: { host: { status: "connecting", epoch: 2 } } }));
  check(Boolean(state().querySelector("img")) && state().getAttribute("aria-label") === "Connecting", "Connecting spinner is missing");
  check(row().getBoundingClientRect().height === disconnectedHeight, "Connecting changed the host row height");
  flushSync(() => useRemoteHosts.setState({ connections: { host: { status: "connected", epoch: 2, sessionId: 1, path: "/" } } }));
  check(row().getBoundingClientRect().height === disconnectedHeight, "Connected changed the host row height");
  root.unmount();
}
run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
