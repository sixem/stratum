// Remote tabs use the familiar folder controls without invoking Windows shell, watcher or transfer actions.
import { Suspense, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { FolderMap } from "@/components/explorer/folderRenderers";
import type { FolderMapVisit } from "@/types/tabs";
import { EmptyState } from "@/components/primitives/EmptyState";
import { buildKeybindFromEvent } from "@/modules/keybinds";
import { useSettingsStore } from "@/modules/settings.store";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import { useRemoteDrag } from "@/modules/remoteDrag";
import { useRemoteStatus } from "@/modules/remoteStatus";
import { clearRemoteGalleryReveal, useGalleryReveal } from "@/modules/galleryReveal";
import { useRemotePaneDirectory } from "@/hooks/ui/menus/usePaneTransferTarget";
import { useStatusLabels } from "@/hooks/domain/metadata/useStatusLabels";
import type { PanePreviewBindings } from "@/hooks/ui/view/useQuickPreview";
import type { LinkedPane } from "@/lib/paneLink";
import type { ViewMode, SortState } from "@/types";
import { filterRemoteEntries, sortRemoteEntries } from "./remoteDirectory";
import { RemoteEntries } from "./RemoteEntries";
import { useRemoteListing } from "./useRemoteListing";
import { listenRemoteDirectoryChanges } from "./remoteChanges";
import { paneScrollCache } from "../virtualPane/paneViewCache";
import { hasVisibleShortcutOverlay, isRemotePaneActive, isRemotePaneShortcutFocus } from "./remotePaneKeyboard";
import "./remoteFolder.scss";

type Props = {
  preview: PanePreviewBindings;
  onPreviewRelease?: (path: string) => boolean;
  pane: LinkedPane;
  tabId: string;
  path: string;
  search: string;
  viewMode: ViewMode;
  mapVisit?: FolderMapVisit;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onNavigate: (path: string, intent?: "listing") => void;
  onOpenTab: (path: string) => void;
  hostId: string;
  refreshVersion?: number;
  sort: SortState;
  onSort: (sort: SortState) => void;
  scrollTop?: number;
  onScrollTop?: (top: number) => void;
};

export function RemoteFolderView(props: Props) {
  const reveal = useGalleryReveal(state => state.remote);
  useEffect(() => {
    if (reveal?.tabId === props.tabId && (reveal.hostId !== props.hostId || reveal.tabPath !== props.path)) {
      clearRemoteGalleryReveal(reveal);
    }
  }, [reveal, props.tabId, props.hostId, props.path]);
  const { profile, connection, sessionId, data, listingKey, loading, cachedOnly, error, refresh, reconnect } = useRemoteListing(props.hostId, props.path, props.refreshVersion);
  const transferLocation = useMemo(() => sessionId !== undefined && data ? ({
    kind: "remote" as const, tabId: props.tabId, profileId: props.hostId, sessionId, path: data.path, displayedPath: props.path, refresh,
  }) : undefined, [props.tabId, props.hostId, props.path, sessionId, data, refresh]);
  useRemotePaneDirectory(props.pane, transferLocation);
  const showHidden = useSettingsStore(s => s.remoteShowHidden);
  const { key: sortKey, dir: sortDirection } = props.sort;
  const listedEntries = data?.entries;
  const sortedEntries = useMemo(() => listedEntries
    ? sortRemoteEntries(listedEntries, { key: sortKey, dir: sortDirection }, showHidden) : [],
  [listedEntries, sortKey, sortDirection, showHidden]);
  const entries = useMemo(() => filterRemoteEntries(sortedEntries, props.search), [sortedEntries, props.search]);
  const connected = connection?.status === "connected";
  const scrollKey = JSON.stringify([props.tabId, props.hostId, sessionId, connection?.epoch, props.path, props.sort.key, props.sort.dir, props.viewMode]);
  useEffect(() => listenRemoteDirectoryChanges(change => {
    if (change.profileId === props.hostId && change.sessionId === sessionId && change.path === data?.path) refresh();
  }), [props.hostId, sessionId, data?.path, refresh]);
  const refreshKeybind = useSettingsStore(s => s.keybinds.refresh);
  // The configurable Refresh keybind reloads this listing while its pane is active and focused.
  // It is claimed even while connecting, so the key never reaches the webview's own reload.
  useEffect(() => {
    if (!refreshKeybind) return;
    const onRefresh = (event: globalThis.KeyboardEvent) => {
      if (useRemoteDrag.getState().preview || event.defaultPrevented) return;
      if (buildKeybindFromEvent(event) !== refreshKeybind) return;
      if (!isRemotePaneActive(props.pane, useBottomPaneStore.getState().active)) return;
      if (!isRemotePaneShortcutFocus(props.pane, document.activeElement, document) || hasVisibleShortcutOverlay(document)) return;
      event.preventDefault(); event.stopPropagation();
      if (connected) refresh();
    };
    window.addEventListener("keydown", onRefresh, true);
    return () => window.removeEventListener("keydown", onRefresh, true);
  }, [connected, props.pane, refresh, refreshKeybind]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const entryMeta = useMemo(() => new Map(entries.map(entry => [entry.path, entry])), [entries]);
  const visibleSelection = useMemo(() => new Set([...selected].filter(path => entryMeta.has(path))), [selected, entryMeta]);
  const total = data?.entries.length ?? 0;
  const { countLabel, selectionLabel } = useStatusLabels({ selected: visibleSelection, entryMeta,
    isFiltered: Boolean(props.search.trim()) || entries.length !== total, visibleCount: entries.length, totalCount: total });
  const failure = error || connection?.error;
  const message = failure || (!profile ? "Remote host unavailable" : connection?.status === "disconnected" ? "Disconnected"
    : !connected ? "Connecting…" : loading ? data ? "Refreshing folder…" : "Loading folder…" : "");
  const level = failure || !profile ? "error"
    : connection?.status !== "disconnected" && (!connected || loading) ? "loading" : "idle";
  useLayoutEffect(() => {
    useRemoteStatus.setState({ [props.pane]: { countLabel: data ? countLabel : "", selectionLabel: props.mapVisit ? "" : selectionLabel, message,
      level } });
    return () => useRemoteStatus.setState({ [props.pane]: null });
  }, [props.pane, props.mapVisit, data, countLabel, selectionLabel, message, level]);
  let content;
  if (!profile) content = <EmptyState title="Remote host unavailable" subtitle="This host is no longer saved. Close this tab, or add the host again in Remote hosts." />;
  // Only a failed connection attempt carries an error; a dropped or closed session does not.
  else if (connection?.status === "disconnected") content = <EmptyState title={connection.error ? "Couldn't connect" : "Disconnected"}
    subtitle={connection.error} actions={[{ label: connection.error ? "Try again" : "Reconnect", onClick: reconnect }]} />;
  else if (error) content = <EmptyState title="Couldn't open folder" subtitle={error} actions={[{ label: "Retry", onClick: refresh }]} />;
  else if (!data) content = <div className="remote-loading" role="status">{connected ? "Loading folder…" : "Connecting…"}</div>;
  else if (props.mapVisit && props.mapVisit.path === props.path) content = <Suspense fallback={<div className="remote-loading">Loading map…</div>}>
    <FolderMap key={JSON.stringify([props.mapVisit.id, data.sessionId, connection?.epoch])} visit={props.mapVisit}
      entries={entries} listingKey={listingKey} hostId={props.hostId} sessionId={data.sessionId} showHidden={showHidden} pane={props.pane} onBrowse={props.onNavigate} />
  </Suspense>;
  else content = <RemoteEntries {...props} cachedOnly={cachedOnly} revealReady={!loading && !cachedOnly} directoryPath={data.path} onSelection={setSelected} key={JSON.stringify([props.hostId, data.sessionId, connection?.epoch, props.path])} entries={entries} sessionId={data.sessionId} sessionEpoch={connection?.epoch ?? 0}
    scrollTop={paneScrollCache.get(scrollKey) ?? props.scrollTop} onScrollTop={top => { paneScrollCache.set(scrollKey, top, 1); props.onScrollTop?.(top); }} />;
  return <section className="remote-folder" aria-label={`Remote folder ${props.path}`}
    data-remote-host={props.hostId} data-remote-folder-path={data?.path ?? props.path}
    onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }} onKeyDown={e => {
      if (useRemoteDrag.getState().preview) return;
      const input = e.target instanceof HTMLInputElement;
      if (!input && e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault(); e.stopPropagation();
        if (e.key === "ArrowLeft" && props.canBack) props.onBack();
        if (e.key === "ArrowRight" && props.canForward) props.onForward();
      }
    }}>

    <div className="remote-body">{content}</div>
    {data && data.omittedEntries > 0 && <p className="remote-omitted">{data.omittedEntries} {data.omittedEntries === 1 ? "name cannot" : "names cannot"} be displayed.</p>}
  </section>;
}
