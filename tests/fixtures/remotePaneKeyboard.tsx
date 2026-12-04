// Mount the real remote views with disposable in-memory SFTP and clipboard replies.
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { PathCrumbsBar } from "@/components/explorer/PathCrumbsBar";
import { RemoteFolderView } from "@/components/remote/RemoteFolderView";
import { setBottomPaneActive, useBottomPaneStore } from "@/modules/bottomPaneStore";
import { useRemoteHosts } from "@/modules/remoteHosts";
import { useRemoteStatus } from "@/modules/remoteStatus";
import { usePromptStore } from "@/modules/promptStore";
import { useSettingsStore } from "@/modules/settings.store";
import { useRemoteEntryDrag } from "@/components/remote/useRemoteEntryDrag";
import { RemoteDragPreview } from "@/components/remote/RemoteDragPreview";
import { useRemoteDrag } from "@/modules/remoteDrag";
import { useFileDrop } from "@/hooks/domain/filesystem/useFileDrop";
import { getPaneDirectory } from "@/hooks/ui/menus/usePaneTransferTarget";
import { openRemoteTab } from "@/modules/remoteTabs";
import { getPaneSessionStore } from "@/modules/sessionStore";
import { useTransferStore } from "@/modules/transferStore";
import type { RemoteTransferReport } from "@/modules/remoteTransferReport";
import { TransferStatusItemActions } from "@/components/transfer/TransferStatusItemActions";
import { DropTargetSubmenu } from "@/components/overlay/DropTargetSubmenu";
import { pasteIntoRemote, pasteRemoteClipboardToLocal } from "@/modules/remoteClipboard";
import { useClipboardStore } from "@/modules/clipboardStore";
import { queueRemoteGalleryReveal, useGalleryReveal } from "@/modules/galleryReveal";
import { exerciseRemotePlaces } from "./remotePlaces";

type Pane = "main" | "bottom";
const displayedPath = (pane: Pane) => pane === "main" ? "/alias/work" : "/bottom";
const reads: Record<Pane, number> = { main: 0, bottom: 0 };
const clipboard: string[] = [];
const releasedDropStages: number[] = [];
let finishUpload: (() => void) | undefined;
let sequence = 1;
let localCut: string[] = [];
let nextReport: RemoteTransferReport | undefined;
let replaceClipboardDuringMove = false;
const transfers: { command: string; args: any }[] = [];
const localDrops: { paths: string[]; mode: string; stage: number | null }[] = [];
const preflightEnds: { transferId: string; cancelled: boolean }[] = [];
const callbacks = new Map<number, (event: any) => void>();
const listeners = new Map<string, number>();
let nextCallback = 1;
let connectingHost: string | undefined;
let finishConnection: (() => void) | undefined;
let disconnects = 0;
let includeLink = false;
const noop = () => {};
const preview = { registerSource: () => noop, onPress: () => false, open: noop };

const published = (index: number, outcome: "copied" | "moved" | "failed" | "cancelled", warning: string | null = null) =>
  ({ index, outcome, result: { path: `/destination/${index}`, backup: null, warning }, error: null });

function finishTransfer(id: string, total: number, moving: boolean) {
  const report: RemoteTransferReport = nextReport ?? {
    status: "completed", error: null,
    counts: { moved: moving ? total : 0, copied: moving ? 0 : total, failed: 0, skipped: 0 },
    items: Array.from({ length: total }, (_, index) => published(index, moving ? "moved" : "copied")),
  };
  nextReport = undefined;
  const work = useTransferStore.getState();
  work.applyQueueSnapshot({ revision: work.snapshotRevision + 1, activeJobs: [], queuedJobs: [], completedJobs: [{
    id, kind: moving ? "move" : "copy", status: report.status, phase: "finalizing", counts: report.counts,
    capabilities: { canPause: false, canCancel: false },
    work: { rootsTotal: total, rootsCompleted: report.counts.moved + report.counts.copied, filesCompleted: 0, bytesCompleted: 0 },
  }] });
  return report;
}

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
  transformCallback: (callback: (event: any) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
  invoke: async (command: string, args: any) => {
    if (command === "release_drop_stage") { releasedDropStages.push(args.id); return; }
    if (command === "remote_transfer_preflight_ended") { preflightEnds.push(args); return; }
    if (command === "remote_connect") {
      connectingHost = args.profileId;
      await new Promise<void>(resolve => { finishConnection = resolve; });
      connectingHost = undefined;
      return { path: "/", sessionId: 77 };
    }
    if (command === "remote_disconnect") { disconnects++; finishConnection?.(); return; }
    if (command === "remote_finish_interrupted_transfers") return { restored: [], warnings: [], deleteNoticeIds: [] };
    if (command === "remote_recovery_details" || command === "local_overwrite_recovery") return [];
    if (command === "remote_begin_listing") return "listing";
    if (command === "remote_cancel_listing") return;
    if (command === "remote_list") {
      const pane = args.profileId as Pane;
      reads[pane]++;
      const path = args.path === "/archive" ? "/archive" : `/${pane}`;
      const names = includeLink ? ["alpha.txt", "beta.txt", "folder", "link"] : ["alpha.txt", "beta.txt", "folder"];
      return { path, sessionId: args.sessionId, omittedEntries: 0,
        entries: names.map(name => ({ name, path: `${path}/${name}`,
          isDir: name === "folder", isSymlink: name === "link", size: 10, modified: 1 })) };
    }
    if (command === "remote_link_target") return { kind: "file", path: "/original" };
    if (command === "remote_resolve_target" && args.path === "/alias") return { kind: "directory", path: "/archive" };
    if (command === "remote_resolve_target" && args.path === "/hidden-alias") return { kind: "directory", path: "/unlisted" };
    if (command === "inspect_overwrite_targets") return {};
    if (command === "transfer_entries") {
      localDrops.push({ paths: args.paths, mode: args.options.mode, stage: args.dropStage });
      return { status: "completed", published: true, copied: 0, moved: 1, skipped: 0, failures: [], movedEntries: [] };
    }
    if (command === "set_remote_clipboard") {
      if (args.expectedSequence !== undefined && args.expectedSequence !== sequence) return 0;
      clipboard.push(String(args.text)); localCut = []; sequence++;
      return args.text ? sequence : 0;
    }
    if (command === "get_file_clipboard") return { paths: localCut, mode: localCut.length ? "move" : "copy", sequence };
    if (command === "finish_file_cut") {
      if (args.sequence === sequence) { localCut = localCut.filter(path => !args.moved.includes(path)); sequence++; }
      return;
    }
    if (command === "plugin:event|listen") { listeners.set(args.event, args.handler); return args.handler; }
    if (command === "plugin:event|unlisten" || command === "file_drop_listener_ready") return undefined;
    if (command === "remote_transfer_file") {
      transfers.push({ command, args });
      if (replaceClipboardDuringMove) {
        replaceClipboardDuringMove = false;
        sequence++;
        localCut = ["C:\\newer-selection"];
      }
      return finishTransfer(args.transferId, args.request.entries.length, true);
    }
    if (command === "remote_transfer_batch") {
      if (args.dropStage === 33) throw new Error("Upload rejected before claiming the attachment");
      transfers.push({ command, args });
      if (args.dropStage === 31) await new Promise<void>(resolve => { finishUpload = resolve; });
      return finishTransfer(args.transferId, args.items.length, args.moving);
    }
    throw new Error(`Unexpected fixture command: ${command}`);
  },
};
(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: noop };
useRemoteHosts.setState({
  profiles: ["main", "bottom"].map(id => ({ id, name: id, destination: `${id}.example`, startPath: "" })),
  connections: { main: { status: "connected", sessionId: 1, epoch: 1, path: "/main" }, bottom: { status: "connected", sessionId: 2, epoch: 1, path: "/bottom" } },
});
const tabIds = { main: openRemoteTab("main", displayedPath("main"), "main"), bottom: openRemoteTab("bottom", "/bottom", "bottom") };
useBottomPaneStore.setState({ open: true, active: false });
useSettingsStore.setState({ showParentEntry: false, remoteThumbnails: false, remoteVideoThumbnails: false });

function PaneView({ pane, sharedHost = false }: { pane: Pane; sharedHost?: boolean }) {
  return <RemoteFolderView pane={pane} tabId={tabIds[pane]} path={sharedHost ? "/archive" : displayedPath(pane)} hostId={sharedHost ? "main" : pane} search=""
    sort={{ key: "name", dir: "asc" }} viewMode="list" preview={preview} canBack={false} canForward={false}
    onBack={noop} onForward={noop} onNavigate={noop} onOpenTab={noop} onSort={noop} />;
}

function Crumbs({ pane, sharedHost = false }: { pane: Pane; sharedHost?: boolean }) {
  const target = useRemoteDrag(state => state.remoteTarget?.kind === "remote-crumb" && state.remoteTarget.pane === pane
    ? state.remoteTarget.path : null);
  const host = sharedHost ? "main" : pane;
  return <PathCrumbsBar pane={pane} remoteHost={host} remoteProfileId={host} dropTargetPath={target}
    path={sharedHost ? "/archive" : displayedPath(pane)} onNavigate={noop} />;
}

function DragDriver() {
  const entries = useMemo(() => new Map(["alpha.txt", "link"].map(name => [`/main/${name}`, {
    name, path: `/main/${name}`, isDir: false, isSymlink: name === "link", size: 10, modified: 1,
  }])), []);
  const start = useRemoteEntryDrag("main", "main", 1, "/main", entries);
  useEffect(() => {
    (window as any).startFixtureDrag = (paths = ["/main/alpha.txt"]) => start(paths, undefined,
      { x: 2, y: 2, ctrlKey: false, shiftKey: false, altKey: false });
    return () => { delete (window as any).startFixtureDrag; };
  }, [start]);
  return null;
}

function Fixture() {
  const preflights = useTransferStore(state => state.localJobs);
  const [fullWidth, setFullWidth] = useState(false);
  const [sharedHost, setSharedHost] = useState(false);
  const drop = useFileDrop({ beginFileActivity: () => noop, currentPath: "", enabled: true, enableTabDropParentFolder: true, enableTabDropSubfolders: true });
  const crumbs = <Crumbs pane="main" />;
  return <div data-layout={fullWidth ? "full" : "default"}>
    <div className="topstack" onFocusCapture={() => setBottomPaneActive(false)}>
      <input id="main-input" aria-label="Main path" />
      {fullWidth && crumbs}
    </div>
    {!fullWidth && <div className="main-crumbs" onFocusCapture={() => setBottomPaneActive(false)}>{crumbs}</div>}
    <main data-file-pane="main" data-pane-path="" data-remote-pane="true" onFocusCapture={() => setBottomPaneActive(false)}><PaneView pane="main" /></main>
    <section className="bottom-pane" onFocusCapture={() => setBottomPaneActive(true)}>
      <input id="bottom-input" aria-label="Bottom path" />
      <Crumbs pane="bottom" sharedHost={sharedHost} />
      <div data-file-pane="bottom" data-pane-path="" data-remote-pane="true"><PaneView pane="bottom" sharedHost={sharedHost} /></div>
    </section>
    <button id="outside">Outside pane</button>
    <button id="sidebar-place" data-is-dir="true" data-path={"C:\\Downloads"}
      data-drop-target={drop.dropTargetPath === "C:\\Downloads" ? "true" : "false"}>Downloads</button>
    <button id="toggle-layout" onClick={() => setFullWidth(value => !value)}>Change layout</button>
    <button id="toggle-host" onClick={() => setSharedHost(value => !value)}>Switch destination host</button>
    <DragDriver />
    <RemoteDragPreview />
    <DropTargetSubmenu open={!!drop.tabDropSubmenu.hostTabId} anchorElement={document.getElementById("fixture-drop-tab")}
      {...drop.tabDropSubmenu} dragPoint={drop.dragPoint} activePath={drop.dropTargetPath} />
    {preflights.map(job => <div key={job.id} data-preflight={job.id}>
      <TransferStatusItemActions job={job} onOpenDestination={noop} />
    </div>)}
  </div>;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function waitFor(condition: () => unknown, message: string) {
  const deadline = Date.now() + 8000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => window.setTimeout(resolve, 20));
  }
}
function press(target: Element, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}
function crumb(pane: Pane) {
  const button = document.querySelector<HTMLButtonElement>(`[data-breadcrumb-pane="${pane}"] .crumb`);
  check(button, `Missing ${pane} breadcrumb`);
  button.focus();
  check(document.activeElement === button, `${pane} breadcrumb did not receive focus`);
  return button;
}
const selected = (pane: Pane) => useRemoteStatus.getState()[pane]?.selectionLabel ?? "";

function point(element: Element) {
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
  const box = element.getBoundingClientRect();
  check(box.width && box.height, "Drop target is not visible");
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}
function dragPointer(type: "pointermove" | "pointerup", at: { x: number; y: number }, modifiers: PointerEventInit = {}) {
  window.dispatchEvent(new PointerEvent(type, { clientX: at.x, clientY: at.y, buttons: type === "pointermove" ? 1 : 0, ...modifiers }));
}
function startDrag() {
  check(typeof (window as any).startFixtureDrag === "function", "Remote drag driver did not mount");
  (window as any).startFixtureDrag();
}
function crumbTarget(pane: Pane, path: string) {
  const target = document.querySelector<HTMLButtonElement>(`[data-breadcrumb-pane="${pane}"] .crumb[data-remote-crumb-path="${path}"]`);
  check(target, `Missing ${pane} drop breadcrumb ${path}`);
  return target;
}

async function exercisePaneTransfers() {
  const settings = useSettingsStore.getState();
  const panes = ["main", "bottom"] as const;
  const files = (pane: Pane) => document.querySelector<HTMLElement>(`[data-file-pane="${pane}"] .remote-entries`)!;
  const openMenu = () => document.querySelector<HTMLElement>('.context-menu[data-open="true"]');
  const action = (label: string) => Array.from(openMenu()!.querySelectorAll<HTMLButtonElement>("button:enabled"))
    .find(button => button.querySelector(".context-label")?.textContent === label + " to other pane");
  const keys = { ctrlKey: true, shiftKey: true };
  const openOn = async (pane: Pane, path: string) => {
    const row = files(pane).querySelector<HTMLElement>(`[data-remote-path="${path}"]`);
    check(row, `${pane} is missing ${path}`);
    row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 2 }));
    await waitFor(openMenu, "Missing remote context menu");
  };
  const dismiss = async () => {
    document.getElementById("outside")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await waitFor(() => !openMenu(), "Context menu stayed open");
  };
  includeLink = true;
  useSettingsStore.setState({ showParentEntry: true, menuPaneTransfers: true,
    keybinds: { ...settings.keybinds, copyToOtherPane: "Control+Shift+y", moveToOtherPane: "Control+Shift+h" } });
  for (const pane of panes) {
    press(crumb(pane), "F5");
    await waitFor(() => files(pane).querySelector('[data-remote-symlink="true"]'), "Missing link in fixture listing");
  }
  for (const pane of panes) {
    const dest = pane === "main" ? "bottom" : "main";
    const list = files(pane);
    list.focus(); press(list, "Home");
    await waitFor(() => list.querySelector('[data-index="0"][aria-selected="true"]'), "Home did not select parent");
    press(list, "ArrowDown", { shiftKey: true });
    await waitFor(() => list.querySelectorAll('[aria-selected="true"]').length === 2, "Range did not include parent");
    const item = list.querySelector<HTMLElement>('[data-index="1"]')!.dataset.remotePath!;
    await openOn(pane, item);
    check(action("Copy") && action("Move"), "File pane commands missing");
    let before = transfers.length;
    action("Copy")!.click();
    await waitFor(() => transfers.length === before + 1, "Menu copy did not reach dispatcher");
    const copy = transfers[before].args;
    check(!copy.moving && copy.profileId === pane && copy.items.length === 1 &&
      copy.items[0].request.remotePath === item && copy.items[0].request.destProfile === dest, "Menu copied the parent or used the wrong host");

    useSettingsStore.setState({ menuPaneTransfers: false });
    await openOn(pane, item);
    check(!action("Copy") && !action("Move"), "Hidden pane menu commands were offered");
    await dismiss();
    before = transfers.length;
    press(crumb(pane), "y", keys);
    await waitFor(() => transfers.length === before + 1, "Hiding the pane menu disabled its copy shortcut");
    check(transfers[before].args.items.length === 1 && transfers[before].args.items[0].request.remotePath === item &&
      !transfers[before].args.moving, "Copy shortcut did not preserve the menu selection");
    before = transfers.length;
    press(crumb(pane), "h", keys);
    await waitFor(() => transfers.length === before + 1, "Hiding the pane menu disabled its move shortcut");
    const move = transfers[before].args;
    check(move.moving && move.profileId === pane && move.items.length === 1 &&
      move.items[0].request.remotePath === item && move.items[0].request.destProfile === dest, "Shortcut used a different selection or host");
    useSettingsStore.setState({ menuPaneTransfers: true });

    await openOn(pane, `/${pane}/link`);
    check(!action("Copy") && !action("Move"), "Menu offered a cross-host link transfer");
    await dismiss();
    before = transfers.length;
    press(crumb(pane), "h", keys); press(crumb(pane), "y", keys);
    await new Promise(resolve => setTimeout(resolve, 20));
    check(transfers.length === before, "Shortcut submitted a cross-host link");
  }

  // Switch the bottom pane to a different folder on the main pane's connection.
  document.getElementById("toggle-host")!.click();
  await waitFor(() => files("bottom")?.querySelector('[data-remote-path="/archive/link"]'), "Second folder did not open on the same session");
  for (const pane of panes) {
    const from = pane === "main" ? "/main" : "/archive", to = pane === "main" ? "/archive" : "/main";
    await openOn(pane, from + "/link");
    check(!action("Copy") && action("Move"), "Same-session link must offer only a move");
    const before = transfers.length;
    if (pane === "main") action("Move")!.click();
    else { await dismiss(); press(crumb(pane), "h", keys); }
    await waitFor(() => transfers.length === before + 1, "Same-session link did not move");
    const { command, args } = transfers[before];
    check(command === "remote_transfer_file" && args.request.kind === "rename" && args.request.parent === from &&
      args.request.destination === to && args.request.entries[0].isSymlink, "Same-session link bypassed rename");
  }
  includeLink = false;
  document.getElementById("toggle-host")!.click();
  await waitFor(() => getPaneDirectory("bottom")?.path === "/bottom", "Cross-host destination was not restored");
  useSettingsStore.setState({ showParentEntry: settings.showParentEntry, menuPaneTransfers: settings.menuPaneTransfers, keybinds: settings.keybinds });
  for (const pane of panes) {
    press(crumb(pane), "F5");
    await waitFor(() => !files(pane).querySelector('[data-remote-symlink="true"]'), "Link stayed after restoring listing");
    press(crumb(pane), "Escape");
  }
}

async function exerciseDrops(layout: string) {
  let mainCrumb = crumb("main");
  check(press(mainCrumb, "a", { ctrlKey: true }).defaultPrevented, `${layout}: select all before drag failed`);
  await waitFor(() => selected("main").startsWith("3 selected"), `${layout}: selection before drag missing`);
  (window as any).startFixtureDrag(["/", "/main/alpha.txt"]);
  dragPointer("pointermove", point(crumbTarget("main", "/")));
  check(useRemoteDrag.getState().preview?.count === 1, `${layout}: parent row entered the drag`);
  check(press(mainCrumb, "Escape").defaultPrevented, `${layout}: Escape did not cancel the drag`);
  await waitFor(() => !useRemoteDrag.getState().preview, `${layout}: Escape left the drag preview visible`);
  check(selected("main").startsWith("3 selected"), `${layout}: cancelling the drag cleared the selection`);
  mainCrumb = crumb("main");
  press(mainCrumb, "Escape");
  await waitFor(() => !selected("main"), `${layout}: selection remained after cancelling the drag`);

  (window as any).startFixtureDrag(["/main/missing"]);
  check(!useRemoteDrag.getState().preview && usePromptStore.getState().prompt?.title === "Drag unavailable", `${layout}: stale drag selection was accepted`);
  usePromptStore.getState().hidePrompt();

  for (const pane of ["main", "bottom"] as const) {
    const target = crumbTarget(pane, "/");
    const at = point(target);
    startDrag();
    dragPointer("pointermove", at);
    await waitFor(() => useRemoteDrag.getState().remoteTarget?.kind === "remote-crumb", `${layout} ${pane}: breadcrumb did not accept a remote drag`);
    check(useRemoteDrag.getState().preview?.action === "move", `${layout} ${pane}: move preview missing`);
    await waitFor(() => target.dataset.dropTarget === "true", `${layout} ${pane}: breadcrumb highlight missing`);
    await waitFor(() => document.querySelector('.remote-drag-preview-action[data-action="move"]'), `${layout} ${pane}: drag preview missing`);
    const count = transfers.length;
    dragPointer("pointerup", at);
    await waitFor(() => transfers.length === count + 1, `${layout} ${pane}: remote drop was not submitted`);
    const sent = transfers[count];
    if (pane === "main") {
      check(sent.command === "remote_transfer_file" && sent.args.request.destination === "/", `${layout}: same-host move used the wrong destination`);
    } else {
      check(sent.command === "remote_transfer_batch" && sent.args.moving === true &&
        sent.args.items[0].request.destProfile === "bottom" && sent.args.items[0].request.remoteFolder === "/", `${layout}: cross-host move used the wrong destination`);
    }
    await waitFor(() => !useRemoteDrag.getState().preview, `${layout} ${pane}: drag preview remained after drop`);

    startDrag();
    dragPointer("pointermove", at, { ctrlKey: true });
    await waitFor(() => useRemoteDrag.getState().preview?.action === "copy", `${layout} ${pane}: copy preview missing`);
    const copies = transfers.length;
    dragPointer("pointerup", at, { ctrlKey: true });
    await waitFor(() => transfers.length === copies + 1, `${layout} ${pane}: copy was not submitted`);
    check(transfers[copies].command === "remote_transfer_batch" && !transfers[copies].args.moving &&
      transfers[copies].args.items[0].request.remoteFolder === "/", `${layout} ${pane}: copy used the wrong destination`);
  }

  const current = crumbTarget("main", "/main");
  startDrag();
  dragPointer("pointermove", point(current));
  check(useRemoteDrag.getState().preview?.action === "unavailable", `${layout}: current folder was accepted`);
  dragPointer("pointerup", point(current));
  check(!useRemoteDrag.getState().preview, `${layout}: invalid drop did not clear the preview`);

  const root = crumbTarget("main", "/");
  startDrag();
  dragPointer("pointermove", point(root), { altKey: true });
  check(useRemoteDrag.getState().preview?.action === "unavailable", `${layout}: Alt advertised an unsupported action`);
  dragPointer("pointerup", point(root), { altKey: true });

  for (const pane of ["main", "bottom"] as const) {
    const at = point(crumbTarget(pane, "/"));
    const before = transfers.length;
    (window as any).startFixtureDrag(["/main/link"]);
    dragPointer("pointermove", at);
    check(useRemoteDrag.getState().preview?.action === (pane === "main" ? "move" : "unavailable"),
      "Drag preview disagreed with link capabilities");
    dragPointer("pointerup", at);
    if (pane === "main") {
      await waitFor(() => transfers.length === before + 1, "Link drop did not reach same-session rename");
      check(transfers[before].args.request.entries[0].isSymlink, "Link drop lost its identity");
    } else check(transfers.length === before, "Cross-host link drop submitted work");
  }

  const folder = document.querySelector('[data-file-pane="main"] [data-remote-path="/main/folder"]');
  check(folder, `${layout}: remote folder row missing`);
  startDrag();
  dragPointer("pointermove", point(folder));
  check(useRemoteDrag.getState().remoteTarget?.kind === "remote-entry", `${layout}: folder row did not accept the drag (${useRemoteDrag.getState().target?.kind})`);
  const folderCount = transfers.length;
  dragPointer("pointerup", point(folder));
  await waitFor(() => transfers.length === folderCount + 1, `${layout}: folder move was not submitted`);
  check(transfers[folderCount].args.request.destination === "/main/folder", `${layout}: folder move targeted the wrong path`);

  const sidebar = document.getElementById("sidebar-place")!;
  startDrag();
  dragPointer("pointermove", point(sidebar), { shiftKey: true });
  check(useRemoteDrag.getState().preview?.action === "move", `${layout}: sidebar move preview missing`);
  await waitFor(() => sidebar.dataset.dropTarget === "true", `${layout}: sidebar highlight missing`);
  const sidebarCount = transfers.length;
  dragPointer("pointerup", point(sidebar), { shiftKey: true });
  await waitFor(() => transfers.length === sidebarCount + 1, `${layout}: sidebar drop was not submitted`);
  check(transfers[sidebarCount].args.items[0].request.localFolder === "C:\\Downloads" && transfers[sidebarCount].args.moving,
    `${layout}: sidebar drop used the wrong action or destination`);

  await waitFor(() => listeners.has("stratum-file-drag"), `${layout}: native drop listener missing`);
  const listener = callbacks.get(listeners.get("stratum-file-drag")!)!;
  const localPoint = point(sidebar);
  const localPosition = { x: localPoint.x * devicePixelRatio, y: localPoint.y * devicePixelRatio };
  const beforeLocal = localDrops.length;
  listener({ payload: { type: "drop", paths: ["C:\\Downloads\\stay.txt", "C:\\Elsewhere\\selected.txt"], mode: "move", stage: null, position: localPosition } });
  await waitFor(() => localDrops.length === beforeLocal + 1, "An explicit local drop failed to move eligible roots");
  check(localDrops[beforeLocal].mode === "move" && localDrops[beforeLocal].paths.join() === "C:\\Elsewhere\\selected.txt", "Local mixed-selection drop submitted its same-parent file");
  const mixedDrives = ["C:\\Elsewhere\\first.txt", "D:\\Elsewhere\\second.txt"];
  listener({ payload: { type: "drop", paths: mixedDrives, mode: "auto", stage: null, position: localPosition } });
  await waitFor(() => localDrops.length === beforeLocal + 2, "A mixed-drive drop did not reach the local queue");
  const mixed = localDrops[beforeLocal + 1];
  check(mixed.mode === "auto" && mixed.paths.join() === mixedDrives.join(), "A mixed-drive drop lost its per-drive behavior");
  for (const pane of ["main", "bottom"] as const) {
    const target = crumbTarget(pane, "/");
    const at = point(target);
    const position = { x: at.x * window.devicePixelRatio, y: at.y * window.devicePixelRatio };
    listener({ payload: { type: "over", position } });
    await waitFor(() => target.dataset.dropTarget === "true", `${layout} ${pane}: native drag highlight missing`);
    const count = transfers.length;
    listener({ payload: { type: "drop", position, paths: ["C:\\Temp\\local.txt"], mode: "copy", stage: null } });
    await waitFor(() => transfers.length === count + 1, `${layout} ${pane}: native upload was not submitted`);
    check(transfers[count].args.items[0].request.kind === "upload" &&
      transfers[count].args.items[0].request.remoteFolder === "/" && transfers[count].args.profileId === pane,
    `${layout} ${pane}: native upload used the wrong destination`);
    await waitFor(() => target.dataset.dropTarget === "false", `${layout} ${pane}: native drag highlight remained`);
  }
}

async function exerciseAliasAndPendingDrop() {
  const alias = crumbTarget("main", "/archive");
  check(alias.textContent === "alias", "Breadcrumb lost its displayed name");
  startDrag();
  dragPointer("pointermove", point(alias));
  check(useRemoteDrag.getState().preview?.action === "move", "Alias did not advertise a move");
  const before = transfers.length;
  dragPointer("pointerup", point(alias));
  await waitFor(() => transfers.length === before + 1, "Alias move was not submitted");
  check(transfers[before].args.request.destination === "/archive", "Move used the displayed alias");

  const listener = callbacks.get(listeners.get("stratum-file-drag")!)!;
  const tab = document.createElement("button");
  Object.assign(tab.dataset, { dropKind: "remote-tab", dropProfile: "main", dropPath: displayedPath("main"), dropId: tabIds.main });
  tab.style.cssText = "position:fixed;top:2px;right:120px;width:80px;height:25px";
  document.body.append(tab);
  const tabPoint = point(tab);
  const tabPosition = { x: tabPoint.x * devicePixelRatio, y: tabPoint.y * devicePixelRatio };
  startDrag();
  dragPointer("pointermove", tabPoint);
  check(useRemoteDrag.getState().preview?.action === "unavailable", "Displayed alias advertised a move back into the source folder");
  dragPointer("pointerup", tabPoint);
  for (const [id, displayed, canonical] of [[tabIds.main, displayedPath("main"), "/main"],
    [openRemoteTab("main", "/hidden-alias", "main"), "/hidden-alias", "/unlisted"]]) {
    Object.assign(tab.dataset, { dropPath: displayed, dropId: id });
    const n = transfers.length;
    listener({ payload: { type: "drop", paths: ["C:\\Temp\\local.txt"], mode: "copy", stage: null, position: tabPosition } });
    await waitFor(() => transfers.length === n + 1, "Tab upload did not dispatch");
    check(transfers[n].args.items[0].request.remoteFolder === canonical, "Tab upload used a different folder's identity");
  }
  tab.remove();
  const pendingIndex = transfers.length;
  const at = point(alias);
  const position = { x: at.x * devicePixelRatio, y: at.y * devicePixelRatio };
  const receive = (pendingDrop: number) => listener({ payload: { type: "receiving", pendingDrop, position } });
  const finish = (pendingDrop: number) => listener({ payload: { type: "drop", pendingDrop, position,
    paths: ["C:\\Temp\\local.txt"], mode: "copy", stage: 30 + pendingDrop } });
  const original = getPaneDirectory("main");
  check(original?.kind === "remote", "Missing remote destination");
  receive(1);
  original.refresh();
  await waitFor(() => getPaneDirectory("main")?.kind === "remote" && getPaneDirectory("main") !== original, "Listing did not refresh");
  finish(1);
  await waitFor(() => transfers.length === pendingIndex + 1, "Refresh lost the pending drop");
  check(transfers[pendingIndex].args.items[0].request.remoteFolder === "/archive", "Upload lost its resolved destination");

  check(transfers[pendingIndex].args.dropStage === 31 && !transfers[pendingIndex].args.moving, "Attachment upload did not claim its stage for copying");
  check(!releasedDropStages.includes(31), "Temporary files were released during upload");
  finishUpload!();
  await waitFor(() => releasedDropStages.includes(31), "Temporary files were not released after upload");

  await waitFor(() => alias.dataset.remoteCrumbPath === "/archive", "Alias did not resolve after refresh");
  receive(3);
  finish(3);
  await waitFor(() => usePromptStore.getState().prompt?.title === "Copy failed", "Rejected upload did not report the error");
  await waitFor(() => releasedDropStages.includes(33), "An open error notice held the temporary file");
  const failure = usePromptStore.getState().prompt!;
  usePromptStore.getState().hidePrompt(failure);
  failure.onConfirm?.();
  receive(2);
  useRemoteHosts.setState(state => ({ connections: { ...state.connections, main: { status: "connected", epoch: 2, sessionId: 3, path: "/main" } } }));
  await waitFor(() => {
    const directory = getPaneDirectory("main");
    return directory?.kind === "remote" && directory.sessionId === 3;
  }, "Destination did not reconnect");
  finish(2);
  await waitFor(() => usePromptStore.getState().prompt?.title === "Drop failed", "Changed session did not report a failed drop");
  check(transfers.length === pendingIndex + 1, "Drop was sent to a replacement session");
  await waitFor(() => releasedDropStages.includes(32), "Rejected attachment drop leaked its stage");
  usePromptStore.getState().hidePrompt();
}

async function exerciseCutPaste() {
  async function acknowledgeMoveWarning(title = "Move needs attention", detail = "Temporary cleanup") {
    await waitFor(() => usePromptStore.getState().prompt?.title === title, "Move warning was lost");
    const warning = usePromptStore.getState().prompt!;
    check(String(warning.content).includes(detail), "Missing cleanup details");
    usePromptStore.getState().hidePrompt(warning);
    warning.onConfirm?.();
  }
  const src = crumb("main");
  press(src, "a", { ctrlKey: true });
  await waitFor(() => selected("main").startsWith("3 selected"), "No range to cut");
  press(src, "x", { ctrlKey: true });
  await waitFor(() => useClipboardStore.getState().remote?.mode === "move", "Ctrl+X did not cut remote entries");
  nextReport = { status: "failed", error: null, counts: { copied: 0, moved: 1, failed: 1, skipped: 1 },
    items: [published(0, "moved", "Temporary cleanup needs attention"), published(1, "failed", "Original retained"),
      { index: 2, outcome: "skipped", result: null, error: null }] };
  const downloading = pasteRemoteClipboardToLocal("C:\\Downloads");
  await waitFor(() => useClipboardStore.getState().remote?.entries.length === 2, "Open failure notice blocked remote Cut reconciliation");
  await downloading;
  await acknowledgeMoveWarning("Move failed", "Original retained");
  check(transfers.at(-1)?.args.moving && transfers.at(-1)?.args.items[0].request.kind === "download", "Cut download became a copy");
  const { items, transferId } = transfers.at(-1)!.args;
  const work = useTransferStore.getState().backendJobs.find(job => job.id === transferId);
  check(work?.status === "failed" && work.moved === 1 && work.copied === 0 && work.failures === 1 && work.skipped === 1,
    "Work miscounted moves with cleanup warnings");
  const remaining = useClipboardStore.getState().remote?.entries.map(entry => entry.path);
  check(remaining?.join() === items.slice(1).map((item: any) => item.request.remotePath).join(), "Cut clipboard lost retained sources or kept a completed move");
  nextReport = { status: "cancelled", error: null, counts: { copied: 0, moved: 0, failed: 0, skipped: 0 },
    items: [published(0, "cancelled", "Original restored after cancellation"),
      { index: 1, outcome: "notStarted", result: null, error: null }] };
  const cancelling = pasteIntoRemote({ profileId: "bottom", sessionId: 2, path: "/bottom" });
  await acknowledgeMoveWarning("Move cancelled", "Original restored");
  await cancelling;
  const cancelled = useTransferStore.getState().backendJobs.find(job => job.id === transfers.at(-1)!.args.transferId);
  check(cancelled?.status === "cancelled" && cancelled.copied === 0 && cancelled.moved === 0 && cancelled.failures === 0,
    "A destination published before cancellation was counted as a completed transfer");
  check(useClipboardStore.getState().remote?.entries.map(entry => entry.path).join() === remaining?.join(),
    "Cancelled and unstarted items left the Cut clipboard");
  press(crumb("bottom"), "v", { ctrlKey: true });
  await waitFor(() => !useClipboardStore.getState().remote, "Completed remote cut was not consumed");
  check(transfers.at(-1)?.args.moving && transfers.at(-1)?.args.items[0].request.destProfile === "bottom", "Cross-host paste missed its destination");
  check(transfers.at(-1)?.args.items.map((item: any) => item.request.remotePath).join() === remaining?.join(), "Second paste resubmitted a completed move");
  localCut = ["C:\\Temp\\one", "C:\\Temp\\two"];
  sequence++;
  nextReport = { status: "completed", error: null, counts: { copied: 0, moved: 1, failed: 0, skipped: 1 },
    items: [published(0, "moved", "Temporary cleanup needs attention"),
      { index: 1, outcome: "skipped", result: null, error: null }] };
  press(crumb("bottom"), "v", { ctrlKey: true });
  await waitFor(() => localCut.length === 1, "Open cleanup warning blocked local Cut reconciliation");
  await acknowledgeMoveWarning();
  check(localCut[0].endsWith("two") && transfers.at(-1)?.args.moving && transfers.at(-1)?.args.items[0].request.kind === "upload", "Wrong source consumed on partial upload");
  press(crumb("main"), "x", { ctrlKey: true });
  await waitFor(() => useClipboardStore.getState().remote?.mode === "move", "Could not cut again");
  const sources = useClipboardStore.getState().remote!.entries;
  nextReport = { status: "failed", error: null, counts: { copied: 0, moved: 0, failed: sources.length, skipped: 0 },
    items: sources.map((_, index) => ({ index, outcome: "failed", result: null, error: "Destination exists" })) };
  await pasteIntoRemote({ profileId: "main", sessionId: 1, path: "/archive" });
  await acknowledgeMoveWarning("Move failed", "Destination exists");
  nextReport = { status: "cancelled", error: null, counts: { copied: 0, moved: 1, failed: 0, skipped: 0 },
    items: [published(0, "moved"), ...sources.slice(1).map((_, i) => ({
      index: i + 1, outcome: "notStarted" as const, result: null, error: null,
    }))] };
  await pasteIntoRemote({ profileId: "main", sessionId: 1, path: "/archive" });
  check(useClipboardStore.getState().remote?.entries.map(entry => entry.path).join() === sources.slice(1).map(entry => entry.path).join(),
    "Same-session cancellation kept a confirmed move or consumed an unstarted item");
  const writes = clipboard.length;
  replaceClipboardDuringMove = true;
  await pasteIntoRemote({ profileId: "main", sessionId: 1, path: "/archive" });
  check(transfers.at(-1)?.args.request.kind === "rename" && transfers.at(-1)?.args.request.destination === "/archive", "Same-host cut did not use a rename");
  check(clipboard.length === writes && localCut[0] === "C:\\newer-selection", "Finishing a cut replaced newer clipboard data");
  press(crumb("main"), "Escape");
}

async function exerciseRemoteTabMenu() {
  // Edge's dump-dom virtual clock advances timers without producing paint frames.
  // Drive the submenu's two positioning frames on that same clock.
  const { requestAnimationFrame, cancelAnimationFrame } = window;
  window.requestAnimationFrame = callback => window.setTimeout(() => callback(performance.now()), 16);
  window.cancelAnimationFrame = id => window.clearTimeout(id);
  openRemoteTab("bottom", "/bottom", "bottom");
  const anchor = document.createElement("button");
  anchor.id = "fixture-drop-tab";
  Object.assign(anchor.dataset, { dropKind: "remote-tab", dropProfile: "bottom", dropPath: "/bottom",
    dropId: getPaneSessionStore("bottom").getState().activeTabId });
  anchor.style.cssText = "position:fixed;top:10px;right:100px;width:100px;height:30px";
  document.body.append(anchor);
  const native = callbacks.get(listeners.get("stratum-file-drag")!)!;
  const position = (el: Element) => { const p = point(el); return { x: p.x * devicePixelRatio, y: p.y * devicePixelRatio }; };
  const row = (path: string) => document.querySelector<HTMLElement>(`.drop-submenu-item[data-drop-path="${path}"]`);
  native({ payload: { type: "over", position: position(anchor) } });
  await waitFor(() => row("/"), "Remote parent row did not load");
  await waitFor(() => row("/")?.closest<HTMLElement>(".drop-submenu-surface")?.style.visibility === "visible", "Remote parent menu did not become visible");
  const before = transfers.length;
  native({ payload: { type: "drop", paths: ["C:\\Temp\\file"], mode: "copy", stage: 40, position: position(row("/")!) } });
  await waitFor(() => transfers.length === before + 1, "Parent upload was not submitted");
  check(transfers[before].args.items[0].request.remoteFolder === "/", "Parent upload used the tab folder");
  check(transfers[before].args.dropStage === 40, "Remote submenu did not upload staged attachments");
  startDrag();
  dragPointer("pointermove", point(anchor));
  await waitFor(() => row("/bottom/folder")?.closest<HTMLElement>(".drop-submenu-surface")?.style.visibility === "visible", "Remote drag did not open subfolders");
  dragPointer("pointerup", point(row("/bottom/folder")!));
  await waitFor(() => transfers.length === before + 2, "Subfolder move was not submitted");
  check(transfers[before + 1].args.moving && transfers[before + 1].args.items[0].request.remoteFolder === "/bottom/folder", "Subfolder move used the wrong destination");
  anchor.remove();
  Object.assign(window, { requestAnimationFrame, cancelAnimationFrame });
}

async function exerciseConnectingDrop() {
  const profile = { id: "offline", name: "Offline host", destination: "offline.example", startPath: "/" };
  useRemoteHosts.setState(state => ({ profiles: [...state.profiles, profile] }));
  openRemoteTab(profile.id, "/", "bottom");
  const tab = document.createElement("button");
  Object.assign(tab.dataset, { dropKind: "remote-tab", dropProfile: profile.id, dropPath: "/",
    dropId: getPaneSessionStore("bottom").getState().activeTabId });
  tab.style.cssText = "position:fixed;top:2px;right:2px;width:80px;height:25px;z-index:1000";
  document.body.append(tab);
  const position = point(tab);
  const drop = () => { startDrag(); dragPointer("pointerup", position, { ctrlKey: true }); };
  const native = callbacks.get(listeners.get("stratum-file-drag")!)!;
  const attachment = (stage: number) => native({ payload: { type: "drop", stage, paths: ["C:\\Temp\\mail.pdf"], mode: "copy",
    position: { x: position.x * devicePixelRatio, y: position.y * devicePixelRatio } } });
  const before = transfers.length;
  drop();
  await waitFor(() => finishConnection, "Drop did not initiate SSH");
  attachment(41);
  await waitFor(() => document.querySelectorAll('[data-preflight] [aria-label="Cancel operation"]').length === 2, "Connecting drops have no Work controls");
  const [first, second] = useTransferStore.getState().localJobs;
  document.querySelector<HTMLButtonElement>(`[data-preflight="${first.id}"] button`)!.click();
  await waitFor(() => useTransferStore.getState().localJobs[0]?.status === "cancelled", "Work did not cancel the connecting drop");
  check(!disconnects && transfers.length === before, "Cancelled a shared SSH session or submitted early");
  check(!releasedDropStages.includes(41), "Attachment was released while connecting");
  finishConnection!();
  await waitFor(() => transfers.length === before + 1, "The other drop did not resume");
  check(transfers[before].args.dropStage === 41, "Connected tab upload lost its attachments");
  check(transfers[before].args.transferId === second.id, "Work lost its job ID after connecting");
  check(preflightEnds.filter(end => end.transferId === first.id && end.cancelled).length === 1, "Cancelled connection must report its Work ID once");
  check(!preflightEnds.some(end => end.transferId === second.id), "A successful handoff ended the transfer before the worker could report it");
  useRemoteHosts.setState(state => ({ connections: {
    ...state.connections, offline: { status: "disconnected", epoch: 2 },
  } }));
  finishConnection = undefined;
  attachment(42);
  await waitFor(() => finishConnection, "Second SSH attempt did not start");
  await waitFor(() => document.querySelector('[data-preflight] [aria-label="Cancel operation"]'), "Missing sole-waiter cancellation");
  document.querySelector<HTMLButtonElement>('[data-preflight] [aria-label="Cancel operation"]')!.click();
  await waitFor(() => disconnects > 0 && useRemoteHosts.getState().connections.offline?.status === "disconnected", "Last cancelled drop left SSH connecting");
  check(transfers.length === before + 1, "A cancelled handshake submitted a drop");
  await waitFor(() => releasedDropStages.includes(42), "Cancelling the connection leaked the attachment stage");
  tab.remove();
}

async function exercise(pane: Pane, layout: string) {
  const other = pane === "main" ? "bottom" : "main";
  let button = crumb(pane);
  const before = { ...reads };
  check(press(button, "F5").defaultPrevented, `${layout} ${pane}: F5 was not handled`);
  await waitFor(() => reads[pane] === before[pane] + 1, `${layout} ${pane}: F5 did not refresh`);
  check(reads[other] === before[other], `${layout} ${pane}: F5 refreshed the wrong pane`);

  const files = document.querySelector<HTMLElement>(`[data-file-pane="${pane}"] .remote-entries`)!;
  files.focus();
  for (const [key, shiftKey, count] of [["ArrowDown", false, 1], ["ArrowDown", true, 2],
    ["ArrowDown", true, 3], ["ArrowUp", true, 2]] as const) {
    check(press(files, key, { shiftKey }).defaultPrevented, `${pane}: arrow not handled`);
    await waitFor(() => selected(pane).startsWith(count + " selected"), `${pane}: expected range of ${count}`);
  }
  button = crumb(pane);
  check(press(button, "a", { ctrlKey: true }).defaultPrevented, `${layout} ${pane}: select all was not handled`);
  await waitFor(() => selected(pane).startsWith("3 selected"), `${layout} ${pane}: select all failed`);
  check(!selected(other), `${layout} ${pane}: select all changed the other pane`);
  const copied = clipboard.length;
  check(press(button, "c", { ctrlKey: true }).defaultPrevented, `${layout} ${pane}: copy was not handled`);
  await waitFor(() => clipboard.length === copied + 1, `${layout} ${pane}: copy did not reach the clipboard`);
  check(clipboard[copied].includes(`${pane}.example:/${pane}/alpha.txt`) && clipboard[copied].includes("beta.txt"),
    `${layout} ${pane}: copy used the wrong selection`);
  check(press(button, "Escape").defaultPrevented, `${layout} ${pane}: clear selection was not handled`);
  await waitFor(() => !selected(pane), `${layout} ${pane}: selection was not cleared`);

  button = crumb(pane);
  check(press(button, "b").defaultPrevented, `${layout} ${pane}: typeahead was not handled`);
  await waitFor(() => selected(pane).startsWith("1 selected"), `${layout} ${pane}: typeahead did not select`);
  button = crumb(pane);
  check(press(button, "Delete").defaultPrevented, `${layout} ${pane}: delete was not handled`);
  check(usePromptStore.getState().prompt?.title === "Delete permanently?", `${layout} ${pane}: delete prompt missing`);
  usePromptStore.getState().hidePrompt();
  check(press(button, "F2").defaultPrevented, `${layout} ${pane}: rename was not handled`);
  const paneSelector = `[data-file-pane="${pane}"]`;
  await waitFor(() => document.querySelector(`${paneSelector} .rename-input`), `${layout} ${pane}: rename input missing`);
  const renameInput = document.querySelector<HTMLInputElement>(`${paneSelector} .rename-input`)!;
  press(renameInput, "Escape");
  await waitFor(() => !document.querySelector(`${paneSelector} .rename-input`), `${layout} ${pane}: rename did not cancel`);
  button = crumb(pane);
  check(press(button, "Escape").defaultPrevented, `${layout} ${pane}: final clear was not handled`);
  await waitFor(() => !selected(pane), `${layout} ${pane}: final selection remained`);
}

async function run() {
  createRoot(document.getElementById("root")!).render(<Fixture />);
  await waitFor(() => document.querySelectorAll(".remote-entries").length === 2, "Remote entries did not mount");
  await waitFor(() => useRemoteStatus.getState().main?.countLabel && useRemoteStatus.getState().bottom?.countLabel,
    "Remote listings did not load");
  for (const pane of ["main", "bottom"] as const) {
    queueRemoteGalleryReveal({ tabId: tabIds[pane], hostId: pane, tabPath: displayedPath(pane), path: `/${pane}/beta.txt` });
    await waitFor(() => !useGalleryReveal.getState().remote, `${pane}: remote gallery reveal did not finish`);
    await waitFor(() => document.querySelector(`[data-file-pane="${pane}"] [data-remote-path="/${pane}/beta.txt"][aria-selected="true"]`),
      `${pane}: remote gallery reveal did not select the requested file`);
    press(crumb(pane), "Escape");
    await waitFor(() => !selected(pane), `${pane}: remote reveal selection did not clear`);
  }
  for (const layout of ["default", "full"]) {
    for (const pane of ["main", "bottom"] as const) await exercise(pane, layout);
    await exercisePaneTransfers();
    await exerciseDrops(layout);
    if (layout === "default") {
      document.getElementById("toggle-layout")!.click();
      await waitFor(() => document.querySelector('[data-layout="full"]'), "Full-width layout did not render");
    }
  }
  await exerciseCutPaste();
  await exerciseRemoteTabMenu();
  await exerciseConnectingDrop();
  await exerciseAliasAndPendingDrop();
  for (const pane of ["main", "bottom"] as const) {
    const input = document.getElementById(`${pane}-input`) as HTMLInputElement;
    input.focus();
    check(!press(input, "a", { ctrlKey: true }).defaultPrevented, `${pane}: input selection was intercepted`);
    check(!selected(pane), `${pane}: input selection changed remote selection`);
    const button = crumb(pane);
    const overlay = document.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.style.cssText = "position:fixed;width:20px;height:20px";
    document.body.append(overlay);
    check(!press(button, "F5").defaultPrevented, `${pane}: F5 bypassed a dialog`);
    check(!press(button, "a", { ctrlKey: true }).defaultPrevented, `${pane}: select all bypassed a dialog`);
    overlay.remove();
  }
  const outside = document.getElementById("outside") as HTMLButtonElement;
  outside.focus();
  check(!press(outside, "F5").defaultPrevented, "F5 was intercepted outside the panes");
  check(!press(outside, "a", { ctrlKey: true }).defaultPrevented, "Select all was intercepted outside the panes");
  outside.blur();
  check(document.activeElement === document.body, "Focus did not return to the document");
  setBottomPaneActive(false);
  check(press(document.body, "a", { ctrlKey: true }).defaultPrevented, "Document focus did not select in the active pane");
  await waitFor(() => selected("main").startsWith("3 selected"), "Document focus selected the wrong pane");
  check(!selected("bottom"), "Document focus changed the inactive pane");
  press(document.body, "Escape");
  await waitFor(() => !selected("main"), "Document focus did not clear the selection");
  await exerciseRemotePlaces(waitFor, async () => {
    await waitFor(() => connectingHost === "main", "Pin did not start SSH for the saved host");
    finishConnection!();
  });
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
