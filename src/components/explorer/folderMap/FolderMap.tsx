// A folder graph scoped to one visit. Only visible, explicitly expanded branches read the filesystem.
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listDir } from "@/api/fs";
import { FileTypeIcon } from "@/components/icons/fileIcons";
import { ToolbarIconButton } from "@/components/primitives/ToolbarIconButton";
import { TooltipWrapper } from "@/components/overlay/Tooltip";
import { getPathName } from "@/lib/paths";
import { toMessage } from "@/lib/fsUtils";
import { compareFolderEntries } from "@/lib/folderEntryOrder";
import { remoteListingRequest } from "@/modules/remoteListingRequest";
import type { FileEntry } from "@/types";
import type { FolderMapVisit } from "@/types/tabs";
import { changeBranch, folderPage, layoutMap, mapSnapshot, MAX_BRANCHES, PAGE_SIZE } from "./model";
import type { Branch, FolderPage } from "./model";
import { useMapCamera } from "./useMapCamera";
import { readMapBranch } from "./branchReads";
import "./folderMap.scss";

type Props = {
  visit: FolderMapVisit;
  entries: readonly FileEntry[] | ReadonlyMap<string, FileEntry>;
  listingKey?: string;
  onBrowse: (path: string) => void;
  hostId?: string;
  sessionId?: number;
  showHidden?: boolean;
};
type Result = { index: number; page?: FolderPage; error?: string };
type ReadPage = (path: string, index: number, signal: AbortSignal) => Promise<FolderPage>;
const nameSort = { key: "name", dir: "asc" } as const;

function BranchRequest({ path, branch, read, receive, revision }: {
  path: string; branch: Branch; read: ReadPage; receive: (path: string, result: Result) => void;
  revision: Props["entries"] | string;
}) {
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const { index } = branch;
    readMapBranch(signal, () => read(path, index, signal)).then(page => {
      if (!signal.aborted) receive(path, { index, page });
    }, cause => {
      if (!signal.aborted) receive(path, { index, error: toMessage(cause, "Could not read folder.") });
    });
    return () => controller.abort();
  }, [path, branch, read, receive, revision]);
  return null;
}

export default function FolderMap({ visit, entries, listingKey, onBrowse, hostId, sessionId, showHidden }: Props) {
  const snapshot = mapSnapshot(visit);
  const [branches, setBranches] = useState(snapshot.branches);
  const [selected, setSelected] = useState(snapshot.selected);
  const [results, setResults] = useState(() => new Map<string, Result>());
  const rootIndex = branches.get(visit.path)?.index ?? 0;
  const rootPage = useMemo(() => folderPage(entries.values(), rootIndex), [entries, rootIndex]);
  const nodes = useMemo(() => layoutMap({
    path: visit.path, name: hostId ? visit.path.split("/").pop() || "/" : getPathName(visit.path) || visit.path,
  }, path => {
    if (path === visit.path) return rootPage;
    const result = results.get(path);
    return result && result.index === branches.get(path)?.index ? result.page : undefined;
  }), [visit, hostId, rootPage, results, branches]);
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
  const read = useCallback<ReadPage>(async (path, index, signal) => {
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
      return folderPage(folders, index);
    }
    const listing = await listDir(path, { search: "type:folder", sort: nameSort, fast: true });
    signal.throwIfAborted();
    return folderPage(listing.entries, index);
  }, [hostId, sessionId, showHidden]);
  const receive = useCallback((path: string, result: Result) => {
    setResults(prev => new Map(prev).set(path, result));
  }, []);
  const change = (path: string, branch?: Branch) => {
    const next = changeBranch(branches, path, branch);
    snapshot.branches = next;
    setBranches(next);
    setResults(prev => new Map([...prev].filter(([key]) => key !== path && next.has(key))));
  };
  const select = (path: string) => { snapshot.selected = path; setSelected(path); };
  const browse = (path: string) => { select(path); onBrowse(path); };
  return <div ref={camera.viewport} className="folder-map" data-tab-content="map" role="region" aria-label="Folder map"
    onPointerDown={event => { if (event.button === 2) event.stopPropagation(); else camera.onPointerDown(event); }}
    onPointerMove={camera.onPointerMove} onLostPointerCapture={camera.onLostPointerCapture}
    onPointerUp={event => { if (event.button === 2) event.stopPropagation(); }}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
    <div className="folder-map-scene" ref={camera.scene}>
      <svg className="folder-map-edges" aria-hidden="true">
        {nodes.map(({ parent, x, y, path }) => parent && <path key={path} data-selected={selected === path || undefined}
          d={`M${parent.x} ${parent.y} C${parent.x + 102} ${parent.y} ${x - 102} ${y} ${x} ${y}`} />)}
      </svg>
      {nodes.map(node => {
        const { path, parent, page } = node;
        const branch = branches.get(path);
        const error = results.get(path)?.error;
        const capped = !branch && branches.size >= MAX_BRANCHES;
        const expandLabel = `${branch ? "Collapse" : "Expand"} ${node.name}`;
        return <div key={path} className="folder-map-node" style={{ left: node.x, top: node.y }}
          data-selected={path === selected || undefined} data-root={!parent || undefined}>
          {parent && branch && <BranchRequest path={path} branch={branch} read={read} receive={receive} revision={listingKey ?? entries} />}
          <TooltipWrapper text={path}>
            <button type="button" className="folder-map-folder" aria-label={`Browse ${node.name}`} aria-pressed={selected === path}
              onClick={event => event.detail === 0 ? browse(path) : select(path)} onDoubleClick={() => browse(path)}
              onFocus={event => { if (event.currentTarget.matches(":focus-visible")) camera.reveal(node); }}>
              <span className="folder-map-glyph"><FileTypeIcon isDir fileKind="generic" extension={null} /></span>
              <span className="folder-map-name">{node.name}</span>
            </button>
          </TooltipWrapper>
          {parent && !node.isSymlink && <TooltipWrapper text={capped ? "Collapse a branch to expand another" : expandLabel}>
            <button type="button" className="folder-map-expand" aria-label={expandLabel} aria-expanded={!!branch} disabled={capped}
              onClick={() => change(path, branch ? undefined : { index: 0, parent: parent.path })}>{branch ? "−" : "+"}</button>
          </TooltipWrapper>}
          {branch && <div className="folder-map-detail">
            {error ? <TooltipWrapper text={error}><button type="button" aria-label={`Retry loading ${node.name}`}
              onClick={() => change(path, { ...branch })}>Retry</button></TooltipWrapper>
              : !page ? <span role="status">Loading…</span> : !page.count ? <span>No subfolders</span>
              : page.count > PAGE_SIZE && <>
                <button type="button" aria-label={`Previous folders in ${node.name}`} disabled={!page.index}
                  onClick={() => change(path, { ...branch, index: page.index - 1 })}>‹</button>
                <span>{page.index + 1} / {Math.ceil(page.count / PAGE_SIZE)}</span>
                <button type="button" aria-label={`Next folders in ${node.name}`} disabled={(page.index + 1) * PAGE_SIZE >= page.count}
                  onClick={() => change(path, { ...branch, index: page.index + 1 })}>›</button>
              </>}
          </div>}
        </div>;
      })}
    </div>
    <div className="folder-map-controls">
      <ToolbarIconButton label="Zoom out" onClick={() => camera.zoom(1 / 1.25)}>−</ToolbarIconButton>
      <span ref={camera.readout} />
      <ToolbarIconButton label="Zoom in" onClick={() => camera.zoom(1.25)}>+</ToolbarIconButton>
      <ToolbarIconButton label="Fit map" onClick={() => camera.fit()}>
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4" />
        </svg>
      </ToolbarIconButton>
    </div>
  </div>;
}
