// Drive the real pane controls, local tab history and remote tab navigation with deterministic listings.
import { useCallback, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { ViewModeButtons } from "@/components/explorer/ViewModeButtons";
import { FileView } from "@/components/explorer/FileView";
import { RemoteTabPane } from "@/components/remote/RemoteTabPane";
import { useTabSession } from "@/hooks/domain/session/useTabSession";
import { useFileViewModel } from "@/hooks/ui/view/useFileViewModel";
import { getDropTargetFromPoint } from "@/lib/dropTarget";
import { createSessionTab, getPaneSessionStore } from "@/modules/sessionStore";
import { useRemoteHosts } from "@/modules/remoteHosts";
import { useSettingsStore } from "@/modules/settings.store";
import type { FileEntry } from "@/types";
import { staticLookupSource } from "@/lib/lookupStore";
import { ROOT_BATCH } from "@/components/explorer/folderMap/model";
import "@/styles/app.scss";

type Pane = "main" | "bottom";
const root = createRoot(document.getElementById("root")!);
const noop = () => {};
const noThumbnails = staticLookupSource(new Map<string, string>());
const preview = { registerSource: () => noop, onPress: () => false, open: noop };
const local = "C:\\work", remote = "/srv";
const requests: string[] = [];
// One more folder than the first map page holds, so "I" starts hidden behind "+1 more".
const fillers = Array.from({ length: ROOT_BATCH - 8 }, (_, i) => "H" + String(i + 1).padStart(2, "0"));
function listing(path: string): FileEntry[] {
  const names = path === local || path === remote
    ? ["A", "B", "C", "D", "E", "F", "G", "H", ...fillers, "I", "photo.png"]
    : path.endsWith("A") ? ["child", "photo.png"] : ["file.txt"];
  return names.map(name => ({ name, path: path + (path.startsWith("/") ? "/" : "\\") + name,
    isDir: !name.includes("."), modified: null, size: null }));
}
mockIPC((command, args) => {
  if (command === "remote_begin_listing") return crypto.randomUUID();
  if (command === "list_dir" || command === "remote_list") {
    const path = args.path as string;
    requests.push(path);
    return { entries: listing(path), path, sessionId: args.sessionId, omittedEntries: 0 };
  }
  return [];
}, { shouldMockEvents: true });
useRemoteHosts.setState({ profiles: [{ id: "host", name: "fixture", destination: "fixture", startPath: remote }],
  connections: { host: { epoch: 1, status: "connected", sessionId: 9, path: remote } } });
useSettingsStore.setState({ thumbnailsEnabled: false, remoteThumbnails: false, thumbnailAppIcons: false, showParentEntry: false });

function Fixture({ pane, sftp }: { pane: Pane; sftp: boolean }) {
  const [path, setPath] = useState(sftp ? "" : local);
  const loadDir = useCallback(async (next: string) => setPath(next), []);
  const tabs = useTabSession({ useStore: getPaneSessionStore(pane), currentPath: path, loadingPath: null, loadDir,
    clearDir: noop, keepFilterOnNavigation: false });
  const entries = useMemo(() => listing(path), [path]);
  const model = useFileViewModel(entries, null);
  const entryMeta = useMemo(() => staticLookupSource(model.entryByPath), [model.entryByPath]);
  const tab = tabs.activeTab!;
  return <section id={pane}>
    <ViewModeButtons viewMode={tabs.viewMode} onChange={tabs.setViewMode} bottom={pane === "bottom"} />
    <button className="back" onClick={tabs.goBack}>Back</button>
    <button className="forward" onClick={tabs.goForward}>Forward</button>
    <div data-file-pane={pane} data-pane-path={path} style={{ display: "flex", height: 350, width: 640, position: "relative" }}>
      {tab.kind === "remote" ? <RemoteTabPane tab={tab} pane={pane} preview={preview} /> :
        <FileView {...useSettingsStore.getState()} {...model} pane={pane} currentPath={path} viewMode={tabs.viewMode}
          viewKey={tab.id + path} scrollRestoreKey={path} scrollRestoreTop={0} sortState={tab.sort} selectedPaths={new Set()}
          pendingDeletePaths={new Set()} pendingTransferPaths={new Set()} entryMeta={entryMeta} thumbnails={noThumbnails}
          onOpenDir={tabs.browseTo} searchQuery="" recentJumps={[]} places={[]} drives={[]} driveInfo={[]}
          onRequestMeta={async () => []} onRequestThumbs={async () => {}} onSetSelection={noop} presenceEnabled={false} />}
    </div>
  </section>;
}

function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }
const wait = () => new Promise(resolve => setTimeout(resolve, 30));
async function until<T>(read: () => T, message: string) {
  for (let i = 0; i < 120; i++) { const value = read(); if (value) return value; await wait(); }
  throw Error(message);
}
async function run(localPane: Pane) {
  const sessionId = localPane === "main" ? 9 : 10;
  useRemoteHosts.setState({ connections: { host: { epoch: sessionId, status: "connected", sessionId, path: remote } } });
  const panes: Pane[] = ["main", "bottom"];
  for (const pane of panes) {
    const folder = pane === localPane;
    const base = createSessionTab(folder ? local : "");
    const tab = folder ? base : { ...base, kind: "remote" as const, remote: { hostId: "host", path: remote } };
    getPaneSessionStore(pane).setState({ tabs: [tab], activeTabId: tab.id });
  }
  flushSync(() => root.render(<>{panes.map(pane => <Fixture key={pane + localPane} pane={pane} sftp={pane !== localPane} />)}</>));
  for (const pane of panes) {
    const el = document.getElementById(pane)!;
    const byLabel = (label: string) => el.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const mapButton = byLabel(pane === "bottom" ? "Bottom pane map view" : "Map view")!;
    const mode = pane === "main" ? "List view" : "Bottom pane thumbnails view";
    const viewport = pane === "main" ? ".list-body" : ".thumb-viewport";
    flushSync(() => byLabel(mode)!.click());
    await until(() => el.querySelector(viewport), "missing " + mode);
    const paneReads = () => requests.filter(path => path.startsWith(pane === localPane ? local : remote));
    const before = paneReads().length;
    flushSync(() => mapButton.click());
    await until(() => byLabel("Expand A"), "missing map in " + pane);
    check(paneReads().length === before, "Map rescanned its root or prefetched descendants: " + paneReads().slice(before));
    check(!byLabel("Explore photo.png") && !byLabel("Explore I"), "Map included files or exceeded its page");
    const rootName = pane === localPane ? "work" : "srv";
    const more = el.querySelector<HTMLButtonElement>(`button[aria-label^="Show more folders in ${rootName} "]`);
    check(more, "hidden folders have no +N more");
    flushSync(() => more.click());
    await until(() => byLabel("Explore I"), "later folders are unreachable");
    flushSync(() => byLabel("Expand A")!.click());
    const child = await until(() => byLabel("Explore child"), "missing expanded child");
    check(paneReads().length === before + 1, "unexpected expansion reads: " + paneReads().slice(before));
    const scene = el.querySelector<HTMLElement>(".folder-map-scene")!;
    const transform = scene.style.transform;
    const canvas = el.querySelector<HTMLElement>(".folder-map")!;
    const bounds = canvas.getBoundingClientRect();
    check(bounds.width >= 630 && bounds.height >= 340, "map did not fill its pane");
    check(!getDropTargetFromPoint(bounds.left + 20, bounds.top + 20), "graph advertised a drop into its root");
    scene.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, clientX: 140, clientY: 135, bubbles: true, cancelable: true }));
    check(transform !== scene.style.transform, "zoom ignored");
    const zoomed = scene.style.transform;
    // Synthetic pointer events have no OS pointer to capture in headless Edge.
    canvas.setPointerCapture = noop;
    for (const [type, x] of [["pointerdown", 30], ["pointermove", 104], ["lostpointercapture", 104]] as const) {
      canvas.dispatchEvent(new PointerEvent(type, { pointerId: 7, clientX: x, clientY: 65, button: 0, bubbles: true }));
    }
    check(zoomed !== scene.style.transform, "pan ignored");
    const camera = scene.style.transform;
    flushSync(() => child.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    await until(() => el.querySelector('[data-root] [aria-label="Explore child"]'), "double-click did not recenter the map");
    flushSync(() => el.querySelector<HTMLButtonElement>(".back")!.click());
    const selectedChild = await until(() => byLabel("Explore child"), "Back lost the selected branch");
    check(selectedChild.getAttribute("aria-pressed") === "true", "Back lost selection");
    flushSync(() => el.querySelector<HTMLButtonElement>(".folder-map-controls .btn")!.click());
    await until(() => el.querySelector(viewport), "did not browse in previous mode");
    const state = getPaneSessionStore(pane).getState();
    const tab = state.tabs.find(t => t.id === state.activeTabId)!;
    const expected = pane === localPane ? local + "\\A\\child" : remote + "/A/child";
    check((tab.kind === "remote" ? tab.remote.path : tab.path) === expected, "opened wrong folder");
    flushSync(() => el.querySelector<HTMLButtonElement>(".back")!.click());
    const restored = await until(() => byLabel("Explore child"), "Back lost the expanded branch");
    check(restored.getAttribute("aria-pressed") === "true" && el.querySelector<HTMLElement>(".folder-map-scene")!.style.transform === camera,
      "Back lost selection or camera");
    check(mapButton.getAttribute("aria-pressed") === "true", "Map picker disagrees with history");
    flushSync(() => el.querySelector<HTMLButtonElement>(".forward")!.click());
    await until(() => el.querySelector(viewport), "Forward lost the browsing view");
    flushSync(() => el.querySelector<HTMLButtonElement>(".back")!.click());
    const rootFolder = await until(() => byLabel("Explore " + rootName), "Back lost the root");
    flushSync(() => rootFolder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const centered = el.querySelector<HTMLElement>(".folder-map-scene")!.style.transform;
    flushSync(() => el.querySelector<HTMLButtonElement>(".folder-map-controls .btn")!.click());
    await until(() => el.querySelector(viewport), "could not browse map root");
    flushSync(() => el.querySelector<HTMLButtonElement>(".back")!.click());
    await until(() => byLabel("Explore child"), "Back from the same path lost its Map visit");
    check(el.querySelector<HTMLElement>(".folder-map-scene")!.style.transform === centered, "root lost its camera");
    flushSync(() => mapButton.click());
    await until(() => el.querySelector(viewport), "toolbar failed to leave Map");
    flushSync(() => el.querySelector<HTMLButtonElement>(".back")!.click());
    await until(() => byLabel("Expand B"), "Back lost Map after a toolbar exit");
  }
  flushSync(() => root.render(null));
}
try {
  await run("main");
  await run("bottom");
  document.documentElement.dataset.testResult = "passed";
} catch (error) {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error);
}
