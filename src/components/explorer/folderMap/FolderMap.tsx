// A folder graph scoped to one visit. Only visible, explicitly expanded branches read the filesystem.
import { type CSSProperties, type MouseEvent, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listDir } from "@/api/fs";
import { useSettingsStore } from "@/modules/settings.store";
import { FileTypeIcon } from "@/components/icons/fileIcons";
import { MinusIcon, PlusIcon } from "@/components/icons/uiIcons";
import { ToolbarIconButton } from "@/components/primitives/ToolbarIconButton";
import { TooltipWrapper } from "@/components/overlay/Tooltip";
import { ContextMenu } from "@/components/overlay/ContextMenu";
import { writeFileClipboard, writeTextClipboard } from "@/modules/clipboardStore";
import { folderPathKey, getParentPath, getPathName } from "@/lib/paths";
import { remoteParent } from "@/lib/remotePaths";
import { toMessage } from "@/lib/fsUtils";
import { compareFolderEntries } from "@/lib/folderEntryOrder";
import { remoteListingRequest } from "@/modules/remoteListingRequest";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import { isTypingElsewhere } from "@/lib";
import type { ContextMenuItem, FileEntry, FolderMapCommands, PlaceContextTarget } from "@/types";
import type { FolderMapVisit } from "@/types/tabs";
import { changeBranch, folderPage, layoutMap, mapSnapshot, MAX_BRANCHES, openBranch, showEarlier, showMore } from "./model";
import type { Branch, Folder, FolderPage, MapNode } from "./model";
import { useMapCamera } from "./useMapCamera";
import { useMapKeyboard } from "./useMapKeyboard";
import { readMapBranch } from "./branchReads";
import "./folderMap.scss";

type Props = {
  visit: FolderMapVisit;
  entries: readonly FileEntry[] | ReadonlyMap<string, FileEntry>;
  listingKey?: string;
  onBrowse: (path: string, intent?: "listing") => void;
  hostId?: string;
  sessionId?: number;
  showHidden?: boolean;
  // The pane this map is in. Typing with nothing focused searches the map in the active pane.
  pane?: "main" | "bottom";
  onOpenNewTab?: (path: string) => void;
  // The pane's shared folder menu and rename. Without them (remote hosts) the map shows its own smaller menu.
  commands?: FolderMapCommands;
  // Folder to select when this visit first opens, such as the one selected in the list or grid.
  focus?: string;
};
type LocalMenu = { x: number; y: number; items: ContextMenuItem[]; keyboard: boolean };
// A result belongs to the exact branch object it was read for; any later change to the branch outdates it.
type Result = { branch: Branch; page?: FolderPage; error?: string };
type ReadPage = (path: string, branch: Branch, signal: AbortSignal) => Promise<FolderPage>;
type PendingFocus = { path: string; pick: (page: FolderPage) => Folder | undefined; from: Element | null };
const nameSort = { key: "name", dir: "asc" } as const;
// Branches with more slots than this shorten their labels until hovered, focused or selected.
const DENSE_SLOTS = 10;
const DEFAULT_ROOT = openBranch(null);
const markLoading = (nodes: MapNode[], loading: (path: string) => boolean) => {
  for (const node of nodes) if (!node.stub && loading(node.path)) node.loading = true;
  return nodes;
};
const nodeButton = (scope: HTMLElement | null, path: string) =>
  scope?.querySelector<HTMLElement>(`[data-map-path="${CSS.escape(path)}"] > :is(.folder-map-folder, .folder-map-stub)`);
// Drive and share roots report themselves as their own parent.
const localParent = (path: string) => {
  const parent = getParentPath(path);
  return parent && folderPathKey(parent) !== folderPathKey(path) ? parent : null;
};

function BranchRequest({ path, branch, read, receive, revision }: {
  path: string; branch: Branch; read: ReadPage; receive: (path: string, result: Result) => void;
  revision: Props["entries"] | string;
}) {
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    readMapBranch(signal, () => read(path, branch, signal)).then(page => {
      if (!signal.aborted) receive(path, { branch, page });
    }, cause => {
      if (!signal.aborted) receive(path, { branch, error: toMessage(cause, "Could not read folder.") });
    });
    return () => controller.abort();
  }, [path, branch, read, receive, revision]);
  return null;
}

export default function FolderMap({
  visit, entries, listingKey, onBrowse, hostId, sessionId, showHidden, pane = "main", onOpenNewTab, commands, focus,
}: Props) {
  // Local folders follow the "Show hidden items" setting; remote hosts pass `showHidden`.
  const localShowHidden = useSettingsStore(state => state.showHiddenItems);
  const [snapshot] = useState(() => mapSnapshot(visit, focus));
  const [branches, setBranches] = useState(snapshot.branches);
  const [selected, setSelected] = useState(snapshot.selected);
  const [results, setResults] = useState(() => new Map<string, Result>());
  const rootBranch = branches.get(visit.path) ?? DEFAULT_ROOT;
  const rootPage = useMemo(() => folderPage(() => entries.values(), rootBranch), [entries, rootBranch]);
  const nodes = useMemo(() => markLoading(layoutMap({
    path: visit.path, name: hostId ? visit.path.split("/").pop() || "/" : getPathName(visit.path) || visit.path,
  }, path => {
    if (path === visit.path) return rootPage;
    // A reloading branch keeps its previous window on screen until the new one arrives.
    return branches.has(path) ? results.get(path)?.page : undefined;
  }), path => path !== visit.path && branches.has(path) && results.get(path)?.branch !== branches.get(path)),
  [visit, hostId, rootPage, results, branches]);
  const camera = useMapCamera(snapshot, nodes);
  // A live listing or filter can remove an open branch without a collapse gesture.
  useEffect(() => {
    let next = branches;
    for (const node of nodes) {
      if (!node.page) continue;
      for (const [path, branch] of next) {
        if (branch.parent === node.path && !node.page.folders.some(folder => folder.path === path && !folder.isSymlink)) {
          next = changeBranch(next, path);
        }
      }
    }
    if (next !== branches) {
      snapshot.branches = next;
      setBranches(next);
      setResults(prev => new Map([...prev].filter(([key]) => next.has(key))));
    }
  }, [nodes, branches, snapshot]);
  const read = useCallback<ReadPage>(async (path, branch, signal) => {
    if (hostId) {
      if (sessionId === undefined) throw new Error("Host disconnected.");
      const remote = { profileId: hostId, sessionId };
      const listing = await remoteListingRequest(signal,
        () => invoke<string>("remote_begin_listing", remote),
        listingId => invoke<{ entries: FileEntry[] }>("remote_list", { ...remote, path, listingId }),
        listingId => invoke("remote_cancel_listing", { ...remote, listingId }));
      signal.throwIfAborted();
      const folders = listing.entries.filter(entry => entry.isDir && (showHidden || !entry.name.startsWith(".")));
      folders.sort((a, b) => compareFolderEntries(a, b, nameSort, true));
      return folderPage(() => folders, branch);
    }
    const listing = await listDir(path, { search: "type:folder", sort: nameSort, fast: true, showHidden: localShowHidden });
    signal.throwIfAborted();
    return folderPage(() => listing.entries, branch);
  }, [hostId, localShowHidden, sessionId, showHidden]);
  const receive = useCallback((path: string, result: Result) => {
    setResults(prev => new Map(prev).set(path, result));
  }, []);
  const change = (path: string, branch?: Branch) => {
    camera.frameBranch(branch ? path : null);
    const next = changeBranch(branches, path, branch);
    snapshot.branches = next;
    setBranches(next);
    setResults(prev => new Map([...prev].filter(([key]) => (key !== path || branch) && next.has(key))));
  };
  const select = (path: string) => { snapshot.selected = path; setSelected(path); };
  const pendingFocus = useRef<PendingFocus | null>(null);
  // Changes a branch's window, then moves focus to the folder `pick` chooses once the new window loads.
  const reloadBranch = (path: string, branch: Branch, pick: PendingFocus["pick"]) => {
    pendingFocus.current = { path, pick, from: document.activeElement };
    change(path, branch);
  };
  // Expanding or collapsing selects that folder, so the selection never points into a hidden subtree.
  const toggle = (path: string, parent: string, branch?: Branch) => {
    select(path);
    if (branch) { pendingFocus.current = null; change(path); }
    else reloadBranch(path, openBranch(parent), page => page.folders[0]);
  };
  // Focus moves only while it is still where the request started, so a click elsewhere meanwhile wins.
  useEffect(() => {
    const pending = pendingFocus.current;
    const node = pending && nodes.find(item => item.path === pending.path);
    if (!pending || node?.loading) return;
    pendingFocus.current = null;
    const target = node?.page && pending.pick(node.page);
    if (target && document.activeElement === pending.from) nodeButton(camera.viewport.current, target.path)?.focus({ preventScroll: true });
  }, [nodes, camera.viewport]);
  const explore = (path: string) => {
    select(path);
    if (path === visit.path) camera.centerRoot();
    else onBrowse(path);
  };
  const focusNode = (path: string) => {
    if (nodes.some(node => node.path === path && !node.stub)) select(path);
    nodeButton(camera.viewport.current, path)?.focus({ preventScroll: true });
  };
  const parentPath = hostId ? (visit.path.replace(/\/+$/, "") ? remoteParent(visit.path) : null) : localParent(visit.path);
  // "+N more" focuses the first folder it reveals; "N earlier" focuses the last one before the old window.
  const expandWindow = (stub: MapNode) => {
    const owner = stub.parent, branch = owner && branches.get(owner.path), page = owner?.page;
    if (!owner || !branch || !page || !stub.stub) return;
    if (stub.stub.side === "after") {
      const end = page.start + page.folders.length;
      reloadBranch(owner.path, showMore(branch, page), next => next.folders[end - next.start]);
    } else {
      reloadBranch(owner.path, showEarlier(branch, page), next => next.folders[page.start - next.start - 1]);
    }
  };
  const tabStop = nodes.some(node => node.path === selected) ? selected : visit.path;
  const [localMenu, setLocalMenu] = useState<LocalMenu | null>(null);
  // Map commands lead the folder menu: leave the map for this folder, redraw the map around it, open or close it.
  const mapActions = (node: MapNode): ContextMenuItem[] => {
    const { path, parent } = node;
    const branch = branches.get(path);
    const items: ContextMenuItem[] = [
      { id: "map-browse", label: "Browse folder", icon: "open-folder", onSelect: () => onBrowse(path, "listing") },
      { id: "map-center", label: parent ? "Center map here" : "Center map", icon: "open", onSelect: () => explore(path) },
    ];
    if (parent && !node.isSymlink) {
      items.push({ id: "map-toggle", label: branch ? "Collapse" : "Expand", icon: branch ? "remove" : "add",
        disabled: !branch && branches.size >= MAX_BRANCHES, onSelect: () => toggle(path, parent.path, branch) });
    }
    if (!parent && parentPath) items.push({ id: "map-parent", label: "Go to parent folder", icon: "open-folder", onSelect: () => onBrowse(parentPath) });
    if (parent && commands) items.push({ id: "map-rename", label: "Rename folder…", icon: "rename", onSelect: () => rename(node) });
    return items;
  };
  const menuTarget = (node: MapNode): PlaceContextTarget =>
    ({ hostId, name: node.name, path: node.path, source: "map", actions: mapActions(node) });
  // Remote hosts have no shared folder menu, so the map offers its own commands and the path.
  const showLocalMenu = (node: MapNode, x: number, y: number, keyboard: boolean) => setLocalMenu({ x, y, keyboard,
    items: [...mapActions(node), { kind: "divider", id: "map-divider" },
      { id: "map-copy-path", label: "Copy path", icon: "copy", onSelect: () => { void writeTextClipboard(node.path); } }] });
  const onFolderPointerUp = (event: PointerEvent<HTMLButtonElement>, node: MapNode) => {
    if (event.button !== 2) return;
    select(node.path);
    if (commands) { commands.openMenu(event, menuTarget(node)); return; }
    event.preventDefault();
    showLocalMenu(node, event.clientX, event.clientY, false);
  };
  // Keyboard menus open under the folder, like the app's other keyboard menus.
  const openMenu = (node: MapNode, native: boolean) => {
    select(node.path);
    const rect = nodeButton(camera.viewport.current, node.path)?.getBoundingClientRect();
    const point = { x: rect?.left ?? 0, y: rect?.bottom ?? 0 };
    if (commands) commands.openMenuAt(menuTarget(node), point, native);
    else showLocalMenu(node, point.x, point.y, true);
  };
  // A new branch object makes the open branch read its folder again.
  const refreshBranch = (path: string) => setBranches(current => {
    const branch = current.get(path);
    if (!branch || path === visit.path) return current;
    const next = new Map(current).set(path, { ...branch });
    snapshot.branches = next;
    return next;
  });
  function rename(node: MapNode) {
    const parent = node.parent?.path;
    commands?.renameFolder(node.path, () => { if (parent) refreshBranch(parent); });
  }
  const collapseAll = () => {
    if (branches.size <= 1) return false;
    pendingFocus.current = null;
    const next = new Map([[visit.path, rootBranch]]);
    snapshot.branches = next;
    setBranches(next);
    setResults(new Map());
    return true;
  };
  const { onKeyDown: onMapKeyDown, typeFromSelection } = useMapKeyboard({
    nodes, branches, rootPath: visit.path, parentPath, tabStop, focusNode, toggle, reloadBranch, collapseAll,
    goToParent: onBrowse, explore, browse: path => onBrowse(path, "listing"), openNewTab: onOpenNewTab, openMenu,
    rename: commands ? rename : undefined,
    copy: hostId ? undefined : node => { void writeFileClipboard([node.path], "copy"); },
    centerRoot: camera.centerRoot, zoom: factor => camera.zoom(factor), fit: () => camera.fit(),
  });
  // Typing after a click on empty space (focus on the page itself) still searches this pane's map.
  const typeRef = useRef(typeFromSelection);
  typeRef.current = typeFromSelection;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) return;
      if (isTypingElsewhere(active) || (pane === "bottom") !== useBottomPaneStore.getState().active) return;
      if (typeRef.current(event)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pane]);
  // A click on the round glyph explores; a click on the name only selects. Keyboard activation explores.
  const onFolderClick = (event: MouseEvent<HTMLButtonElement>, path: string) => {
    const onGlyph = (event.target as Element).closest(".folder-map-glyph");
    if (event.detail === 0 || (onGlyph && event.detail === 1)) explore(path);
    else if (!onGlyph) select(path);
  };
  return <div ref={camera.viewport} className="folder-map" data-tab-content="map" role="region" aria-label="Folder map"
    tabIndex={-1} onKeyDown={onMapKeyDown}
    onPointerDown={event => { if (event.button === 2) event.stopPropagation(); else camera.onPointerDown(event); }}
    onPointerMove={camera.onPointerMove} onLostPointerCapture={camera.onLostPointerCapture}
    onPointerUp={event => { if (event.button === 2) event.stopPropagation(); }}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
    <div className="folder-map-scene" ref={camera.scene}>
      <svg className="folder-map-edges" aria-hidden="true">
        {nodes.map(({ parent, x, y, path, stub }) => parent && <path key={path} data-selected={selected === path || undefined}
          data-stub={stub ? true : undefined} pathLength="1" d={`M${parent.x} ${parent.y} L${x} ${y}`} />)}
      </svg>
      {nodes.map(node => {
        const { path, parent, page } = node;
        const style = { transform: `translate(${node.x}px, ${node.y}px)`,
          "--enter-x": `${((parent?.x ?? 0) - node.x) * 0.16}px`, "--enter-y": `${((parent?.y ?? 0) - node.y) * 0.16}px` } as CSSProperties;
        if (node.stub) {
          const label = node.stub.side === "after" ? `+${node.stub.hidden.toLocaleString()} more` : `${node.stub.hidden.toLocaleString()} earlier`;
          return <div key={path} className="folder-map-node" style={style} data-map-path={path}>
            <button type="button" className="folder-map-stub" tabIndex={-1}
              aria-label={`Show ${node.stub.side === "after" ? "more" : "earlier"} folders in ${parent?.name} (${node.stub.hidden.toLocaleString()} hidden)`}
              onClick={() => expandWindow(node)}
              onFocus={event => { if (event.currentTarget.matches(":focus-visible")) camera.reveal(node); }}>{label}</button>
          </div>;
        }
        const branch = branches.get(path);
        const error = results.get(path)?.error;
        const capped = !branch && branches.size >= MAX_BRANCHES;
        const expandLabel = `${branch ? "Collapse" : "Expand"} ${node.name}`;
        return <div key={path} className="folder-map-node" style={style} data-map-path={path}
          data-selected={path === selected || undefined} data-root={!parent || undefined}
          data-dense={(parent?.page?.folders.length ?? 0) > DENSE_SLOTS || undefined}>
          {parent && branch && <BranchRequest path={path} branch={branch} read={read} receive={receive} revision={listingKey ?? entries} />}
          <TooltipWrapper text={path}>
            <button type="button" className="folder-map-folder" aria-label={`Explore ${node.name}`} aria-pressed={selected === path}
              tabIndex={path === tabStop ? 0 : -1} aria-keyshortcuts="Enter Space ArrowUp ArrowDown ArrowLeft ArrowRight + -"
              onClick={event => onFolderClick(event, path)}
              onDoubleClick={event => { if (!(event.target as Element).closest(".folder-map-glyph")) explore(path); }}
              onPointerDown={event => {
                if (event.button === 2) commands?.closeMenuOnPress(event, { hostId, name: node.name, path, source: "map" });
              }}
              onPointerUp={event => onFolderPointerUp(event, node)}
              onFocus={event => { if (event.currentTarget.matches(":focus-visible")) camera.reveal(node); }}>
              <span className="folder-map-glyph"><FileTypeIcon isDir fileKind="generic" extension={null} /></span>
              <span className="folder-map-name">{node.name}</span>
            </button>
          </TooltipWrapper>
          {parent && !node.isSymlink && <TooltipWrapper text={capped ? "Collapse a branch to expand another" : expandLabel}>
            <button type="button" className="folder-map-expand" aria-label={expandLabel} aria-expanded={!!branch} disabled={capped}
              tabIndex={-1} onClick={() => toggle(path, parent.path, branch)}>{branch ? <MinusIcon /> : <PlusIcon />}</button>
          </TooltipWrapper>}
          {!parent && parentPath && <TooltipWrapper text={`Go to parent folder (${parentPath})`}>
            <button type="button" className="folder-map-expand" aria-label="Go to parent folder" tabIndex={-1}
              onClick={() => onBrowse(parentPath)}><MinusIcon /></button>
          </TooltipWrapper>}
          {branch && (error || !page?.count) && <div className="folder-map-detail">
            {error ? <TooltipWrapper text={error}><button type="button" aria-label={`Retry loading ${node.name}`}
              onClick={() => change(path, { ...branch })}>Retry</button></TooltipWrapper>
              : !page ? <span role="status">Loading…</span> : <span>No subfolders</span>}
          </div>}
        </div>;
      })}
    </div>
    <ContextMenu open={!!localMenu} x={localMenu?.x ?? 0} y={localMenu?.y ?? 0} items={localMenu?.items ?? []}
      focusFirstItem={localMenu?.keyboard} onClose={() => setLocalMenu(null)} />
    <div className="folder-map-controls">
      <button className="btn ghost" type="button" onClick={() => onBrowse(selected, "listing")}
        disabled={!nodes.some(node => node.path === selected)}>Browse folder</button>
      <ToolbarIconButton label="Zoom out" onClick={() => camera.zoom(1 / 1.25)}><MinusIcon /></ToolbarIconButton>
      <span ref={camera.readout} />
      <ToolbarIconButton label="Zoom in" onClick={() => camera.zoom(1.25)}><PlusIcon /></ToolbarIconButton>
      <ToolbarIconButton label="Fit map" onClick={() => camera.fit()}>
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4" />
        </svg>
      </ToolbarIconButton>
    </div>
  </div>;
}
