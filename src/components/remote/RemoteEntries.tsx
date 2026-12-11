// Adapt an SFTP listing to the explorer's regular list and grid.
import { Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { FileGrid, FileList } from "../explorer/folderRenderers";
import { ContextMenu } from "../overlay/ContextMenu";
import { buildEntryItems } from "@/lib/entryItems";
import { useScrollRequest } from "@/hooks/perf/scroll/useScrollRequest";
import { buildKeybindFromEvent } from "@/modules/keybinds";
import { shallow } from "zustand/shallow";
import { useSettingsStore } from "@/modules/settings.store";
import { usePaneTransferCommand } from "@/hooks/ui/menus/usePaneTransferCommand";
import { buildPaneTransferItems } from "@/hooks/ui/menus/entryMenu/buildPaneTransferItems";
import { withContextMenuShortcuts } from "@/hooks/ui/menus/contextMenuShortcuts";
import type { PanePreviewBindings, PreviewGallerySource } from "@/hooks/ui/view/useQuickPreview";
import type { LinkedPane } from "@/lib/paneLink";
import type { SortState, ViewMode } from "@/types";
import { isPreviewableEntry } from "@/lib/fileKind";
import { staticLookupSource } from "@/lib/lookupStore";
import { openRemoteFile } from "./remoteOpen";
import { showLocalCopies } from "./LocalCopies";
import { canBrowseEntry, remoteParent, type RemoteEntry } from "./remoteDirectory";
import { useRemoteThumbnails } from "./useRemoteThumbnails";
import { useRemoteEntryDrag } from "./useRemoteEntryDrag";
import { useRemoteDrag } from "@/modules/remoteDrag";
import { resolveRemoteLink, useRemoteLinks } from "./useRemoteLinks";
import { showRemoteError } from "./remoteErrors";
import { useCreateEntryPrompt } from "@/hooks/ui/app/useCreateEntryPrompt";
import { useLayoutMenuItems } from "@/hooks/ui/menus/useLayoutMenuItems";
import { buildEntryOpenItems } from "@/hooks/ui/menus/entryMenu/buildEntryOpenItems";
import { buildEntryRenameItems } from "@/hooks/ui/menus/entryMenu/buildEntryRenameItems";
import type { ContextMenuItem } from "@/types";
import { useRemoteOperations } from "./useRemoteOperations";
import { useClipboardStore, writeRemoteClipboard, writeTextClipboard } from "@/modules/clipboardStore";
import { clearRemoteGalleryReveal, useGalleryReveal } from "@/modules/galleryReveal";
import { useRemoteHosts } from "@/modules/remoteHosts";
import { usePlacesStore } from "@/modules/placesStore";
import { pasteIntoRemote } from "@/modules/remoteClipboard";
import { showRemoteProperties } from "./RemoteProperties";
import { openRemoteQuickMove } from "@/modules/quickMoveSession";
import { selectedRemoteEntries } from "./remoteSelection";
import { useCachedPaneSelection } from "../virtualPane/useCachedPaneSelection";
import { selectPaneViewSettings } from "../virtualPane/paneViewSettings";
import { handleSelectAllOrClear, useVirtualPaneKeyboard } from "../virtualPane/useVirtualPaneKeyboard";

type Props = {
  preview: PanePreviewBindings; onPreviewRelease?: (path: string) => boolean;
  entries: RemoteEntry[]; pane: LinkedPane; path: string; search: string;
  hostId: string; sessionId: number; viewMode: ViewMode; sort: SortState;
  sessionEpoch: number;
  cachedOnly: boolean;
  revealReady: boolean;
  tabId: string;
  directoryPath: string;
  onSelection: (selected: Set<string>) => void;
  onSort: (sort: SortState) => void;
  onNavigate: (path: string) => void;
  onOpenTab: (path: string) => void;
  scrollTop?: number;
  onScrollTop?: (top: number) => void;
};

const emptyPaths = new Set<string>();
// Remote panes draw previews through externalPreview, so the local thumbnail source stays empty.
const emptyPreviews = staticLookupSource(new Map<string, string>());
const noop = () => {};
const listingMetadata = async () => [];
// Escape belongs to the active drag until its preview has been cleared.
const isRemoteDragActive = () => Boolean(useRemoteDrag.getState().preview);

export function RemoteEntries(props: Props) {
  const { path, hostId, sessionId, onSelection } = props;
  const [visible, setVisible] = useState<RemoteEntry[]>([]);
  const entries = useRemoteLinks(props.entries, visible, hostId, sessionId);
  const hoveredDrop = useRemoteDrag(state => state.remoteTarget?.pane === props.pane && state.remoteTarget.kind === "remote-entry" ? state.remoteTarget.path : null);
  const settings = useSettingsStore(state => ({
    ...selectPaneViewSettings(state),
    galleryAudio: state.galleryAudio,
    menuPaneTransfers: state.menuPaneTransfers,
    remoteShowHidden: state.remoteShowHidden,
    remoteThumbnails: state.remoteThumbnails,
    remoteVideoThumbnails: state.remoteVideoThumbnails,
    thumbnailAppIcons: state.thumbnailAppIcons,
    updateSettings: state.updateSettings,
  }), shallow);
  const canPaste = useClipboardStore(state => Boolean(state.remote?.entries.length || state.clipboard?.paths.length));
  const parent = settings.showParentEntry && !props.search.trim() && entries.length > 0 && path !== "/" ? remoteParent(path) : null;
  const items = useMemo(() => buildEntryItems(entries, parent), [entries, parent]);
  const paths = useMemo(() => items.map(item => item.type === "parent" ? item.path : item.entry.path), [items]);
  const entryByPath = useMemo(() => new Map(entries.map(entry => [entry.path, entry])), [entries]);
  // Remote listings carry their own sizes and dates; a new listing replaces the source.
  const entryMetaSource = useMemo(() => staticLookupSource(entryByPath), [entryByPath]);
  const folder = useMemo(() => ({ profileId: hostId, sessionId, path: props.directoryPath }), [hostId, sessionId, props.directoryPath]);
  const remoteSelection = useCallback((paths: string[]) => ({
    kind: "remote" as const, folder, entries: selectedRemoteEntries(paths, entryByPath),
  }), [folder, entryByPath]);
  const paneTransfer = usePaneTransferCommand(props.pane, folder, remoteSelection);
  const startDrag = useRemoteEntryDrag(props.pane, hostId, sessionId, props.directoryPath, entryByPath, parent);
  const key = JSON.stringify([hostId, sessionId, path]);
  const selectionKey = JSON.stringify([props.tabId, hostId, sessionId, props.sessionEpoch, props.directoryPath]);
  const container = useRef<HTMLDivElement>(null);
  const selection = useCachedPaneSelection(paths, key, selectionKey);
  const copySelection = useCallback((selectedPaths: string[], mode: "copy" | "move" = "copy") => {
    const host = useRemoteHosts.getState().profiles.find(profile => profile.id === hostId);
    const selectedEntries = selectedRemoteEntries(selectedPaths, entryByPath);
    if (host && selectedEntries.length) void writeRemoteClipboard({ profileId: hostId, host: host.destination, path: props.directoryPath, entries: selectedEntries, mode });
  }, [entryByPath, hostId, props.directoryPath]);
  const paste = useCallback((destination = props.directoryPath) => {
    void pasteIntoRemote({ profileId: hostId, sessionId, path: destination }).catch(error =>
      showRemoteError("Paste failed", error, "Couldn't paste the items."));
  }, [hostId, sessionId, props.directoryPath]);
  const ops = useRemoteOperations(hostId, sessionId, props.directoryPath, selection.clearSelection, props.pane);
  const quickMove = useCallback((items: RemoteEntry[]) => openRemoteQuickMove({
    profileId: hostId, sessionId, epoch: props.sessionEpoch, path: props.directoryPath,
  }, items), [hostId, sessionId, props.sessionEpoch, props.directoryPath]);
  // Selection commands have the same effect when a pane control has focus.
  const handleSelectionShortcut = useCallback((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return false;
    const binding = buildKeybindFromEvent(event);
    const key = event.key.toLowerCase();
    const selected = selection.selected;
    const anchor = selection.getAnchorPath();
    if (event.ctrlKey && !event.altKey && !event.shiftKey && (key === "c" || key === "x") && selected.size) {
      copySelection([...selected], key === "x" ? "move" : "copy");
    } else if (event.ctrlKey && !event.altKey && !event.shiftKey && key === "v") {
      paste();
    } else if (!event.repeat && binding === settings.keybinds.renameSelection && anchor && selected.size && entryByPath.has(anchor)) {
      if (selected.size === 1) ops.startRename(entryByPath.get(anchor)!);
      else ops.startBatchRename(entries.filter(entry => selected.has(entry.path)));
    } else if (!event.repeat && binding === settings.keybinds.deleteSelection && selected.size) {
      ops.deleteEntries(selectedRemoteEntries(selected, entryByPath));
    } else if (!event.repeat && binding === settings.keybinds.quickMove && selected.size) {
      return quickMove(selectedRemoteEntries(selected, entryByPath));
    } else if (!event.repeat && binding && (binding === settings.keybinds.copyToOtherPane || binding === settings.keybinds.moveToOtherPane)) {
      return paneTransfer([...selected])?.run(binding === settings.keybinds.copyToOtherPane ? "copy" : "move") ?? false;
    } else if (binding === "Alt+Enter") {
      const items = selectedRemoteEntries(selected, entryByPath);
      if (!event.repeat && items.length === 1) showRemoteProperties({ profileId: hostId, sessionId, path: items[0].path });
    } else if (!handleSelectAllOrClear(event, selection, entries.map(entry => entry.path))) return false;
    return true;
  }, [copySelection, paste, selection.selected, selection.getAnchorPath, selection.setSelection, selection.clearSelection,
    settings.keybinds.renameSelection, settings.keybinds.deleteSelection, entryByPath, entries,
    ops.startRename, ops.startBatchRename, ops.deleteEntries, quickMove, settings.keybinds.quickMove,
    paneTransfer, settings.keybinds.copyToOtherPane, settings.keybinds.moveToOtherPane, hostId, sessionId]);
  const createPrompt = useCreateEntryPrompt();
  const createFolderAndOpen = async (folder: string, name: string) => {
    if (await ops.create(folder, name, true)) props.onNavigate(`${folder.replace(/\/$/, "")}/${name}`);
  };
  const backgroundMenu = useLayoutMenuItems({ currentPath: props.directoryPath, sortState: props.sort,
    onSortChange: props.onSort, onPaste: paste, onCreateFolder: (folder, name) => ops.create(folder, name, true),
    onCreateFolderAndGo: createFolderAndOpen, onCreateFile: (folder, name) => ops.create(folder, name, false), preserveWhitespace: true,
    shellAvailability: null, menuOpenPwsh: false, menuOpenWsl: false, onOpenShell: noop,
    hiddenItems: { shown: settings.remoteShowHidden, onToggle: () => settings.updateSettings({ remoteShowHidden: !settings.remoteShowHidden }) } });
  useLayoutEffect(() => { onSelection(selection.selected); }, [onSelection, selection.selected]);
  const gallery = useMemo<PreviewGallerySource>(() => ({
    remote: { profileId: hostId, sessionId }, items: entries.filter(entry => !entry.isSymlink), entryByPath,
    origin: { pane: props.pane, tabId: props.tabId, tabPath: props.path, folderPath: props.directoryPath, search: props.search },
    onSelectPath: path => selection.setSelection([path], path),
  }), [hostId, sessionId, entries, entryByPath, selection.setSelection, props.pane, props.tabId, props.path, props.directoryPath, props.search]);
  const register = props.preview.registerSource;
  const getSelectionSnapshot = selection.getSelectionSnapshot;
  useLayoutEffect(() => {
    const root = container.current;
    const paneRoot = root?.closest<HTMLElement>('[data-file-pane]');
    if (!root || !paneRoot) return;
    return register({ getGallery: () => gallery, paneRoot, filesRoot: paneRoot,
      isCurrent: () => root.isConnected, getSelectionSnapshot });
  }, [gallery, register, getSelectionSnapshot]);
  const preview = useRemoteThumbnails(hostId, sessionId, visible, props.viewMode === "thumbs" && settings.remoteThumbnails,
    props.viewMode === "thumbs" && settings.remoteVideoThumbnails);
  const [menu, setMenu] = useState<{ path?: string; x: number; y: number } | null>(null);

  const columns = useRef(1);
  const { scrollRequest, requestScrollToIndex } = useScrollRequest();
  const reveal = useGalleryReveal(state => state.remote);
  useLayoutEffect(() => {
    if (!reveal || reveal.tabId !== props.tabId || reveal.hostId !== hostId || !props.revealReady) return;
    if (reveal.tabPath !== path) { clearRemoteGalleryReveal(reveal); return; }
    const index = paths.indexOf(reveal.path);
    clearRemoteGalleryReveal(reveal);
    if (index < 0 || !entryByPath.has(reveal.path)) return;
    selection.setSelection([reveal.path], reveal.path);
    requestScrollToIndex(index, undefined, props.viewMode === "list" ? "center" : "nearest");
  }, [reveal, props.tabId, props.revealReady, props.viewMode, hostId, path, paths, entryByPath,
    selection.setSelection, requestScrollToIndex]);
  const browsable = (target: string) => target === parent || !!entryByPath.get(target) && canBrowseEntry(entryByPath.get(target)!);
  const showMenu = (event: PointerEvent, target: { path: string }) => {
    if (target.path !== parent && !entryByPath.has(target.path)) return;
    if (!selection.selected.has(target.path)) selection.setSelection([target.path]);
    setMenu({ path: target.path, x: event.clientX, y: event.clientY });
  };
  const openFile = (target: string) => {
    const entry = entryByPath.get(target);
    if (!entry || entry.isDir) return;
    if (entry.isSymlink) {
      void resolveRemoteLink(hostId, sessionId, target).then(result => {
        if (result.kind === "directory") props.onNavigate(target);
        else openRemoteFile(hostId, sessionId, result.path);
      }).catch(error => showRemoteError("Couldn't open symbolic link", error));
      return;
    }
    const canPreview = isPreviewableEntry(entry, settings.galleryAudio);
    openRemoteFile(hostId, sessionId, target, canPreview ? () => props.preview.open(target) : undefined);
  };
  const onKeyDown = useVirtualPaneKeyboard({
    pane: props.pane, container, items, paths, path, viewMode: props.viewMode,
    typeaheadResetKeys: [key, props.search, props.viewMode], selection, requestScrollToIndex, gridColumns: columns,
    onSelectionShortcut: handleSelectionShortcut, canBrowse: browsable,
    canShowMenu: target => browsable(target) || entryByPath.has(target),
    onShowMenu: (target, x, y) => setMenu({ path: target, x, y }),
    onOpenFile: openFile, onNavigate: props.onNavigate, onOpenTab: props.onOpenTab,
    ignoreWindowKey: isRemoteDragActive,
  });
  const common = {
    view: { remote: true, remoteProfileId: hostId, currentPath: props.directoryPath, entryByPath, items, loading: false, searchQuery: props.search, sortState: props.sort,
      viewKey: key, scrollRestoreKey: key, scrollRestoreTop: props.scrollTop ?? 0, scrollRequest,
      removalScope: JSON.stringify([selectionKey, props.search, props.sort.key, props.sort.dir, settings.remoteShowHidden, props.cachedOnly]),
      smoothScroll: settings.smoothScroll, canGoUp: path !== "/", onGoUp: () => props.onNavigate(remoteParent(path)) },
    selection: { selectedPaths: selection.selected, pendingDeletePaths: emptyPaths, pendingTransferPaths: emptyPaths,
      onSelectItem: selection.selectItem, onSetSelection: selection.setSelection, onClearSelection: selection.clearSelection },
    navigation: { canBrowseEntry: browsable, onOpenDir: props.onNavigate, onOpenDirNewTab: props.onOpenTab,
      onOpenEntry: (path: string) => { if (browsable(path)) props.onNavigate(path); else openFile(path); } },
    metadata: { entryMeta: entryMetaSource, onRequestMeta: listingMetadata },
    rename: { renameTargetPath: ops.target?.path, renameValue: ops.value, onRenameChange: ops.setValue,
      onRenameCommit: ops.commitRename, onRenameCancel: ops.cancelRename },
    contextMenu: { onEntryContextMenu: showMenu,
      onContextMenuDown: (event: PointerEvent) => event.preventDefault(),
      onContextMenu: (event: PointerEvent) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); } },
    preview: { onEntryPreviewPress: (path: string) => entryByPath.get(path)?.isSymlink ? false : props.preview.onPress(path), onEntryPreviewRelease: props.onPreviewRelease },
    dragDrop: { onStartDragOut: startDrag, dropTargetPath: hoveredDrop },
    creation: { preserveWhitespace: true, onCreateFolder: (folder: string, name: string) => ops.create(folder, name, true),
      onCreateFolderAndGo: createFolderAndOpen, onCreateFile: (folder: string, name: string) => ops.create(folder, name, false) },
  };
  const menuPath = menu?.path;
  const pinPath = menuPath ?? path;
  const savedPlace = usePlacesStore(state => state.places.find(place => place.hostId === hostId && place.path === pinPath));
  const pinItem: ContextMenuItem = {
    id: "place-target-pin-toggle", label: savedPlace?.pinned ? "Unpin from places" : "Pin to places",
    icon: savedPlace?.pinned ? "unpin" : "pin",
    onSelect: () => {
      const store = usePlacesStore.getState();
      if (savedPlace?.pinned) store.unpinPlace(savedPlace);
      else store.addPlace({ hostId, path: pinPath }, undefined, { pinned: true });
    },
  };
  const menuEntry = menuPath ? entryByPath.get(menuPath) : undefined;
  const menuEntries = !menuEntry ? [] : selection.selected.has(menuEntry.path)
    ? selectedRemoteEntries(selection.selected, entryByPath) : [menuEntry];
  const menuPaths = menuEntries.map(entry => entry.path);
  const showCreate = (folder: string, kind: "file" | "folder") => createPrompt({
    kind, parentPath: folder, preserveWhitespace: true,
    onCreate: (target, name) => ops.create(target, name, kind === "folder"),
    onCreateAndGo: kind === "folder" ? createFolderAndOpen : undefined,
  });
  const menuItems: ContextMenuItem[] = !menu ? [] : !menuPath ? [...backgroundMenu, pinItem] : !menuEntry ? [] : [
    ...buildEntryOpenItems({ target: menuEntry, targetCount: menuPaths.length, onOpenEntry: openFile,
      onOpenDir: props.onNavigate, onOpenDirNewTab: props.onOpenTab,
      onOpenGallery: !menuEntry.isSymlink && isPreviewableEntry(menuEntry, settings.galleryAudio) ? props.preview.open : undefined,
      galleryPath: menuEntry.path }),
    ...(!menuEntry.isDir && menuPaths.length === 1 ? [{ id: "local-copies", label: "Show local copies…", icon: "open-folder" as const,
      onSelect: () => {
        const host = useRemoteHosts.getState().profiles.find(profile => profile.id === hostId)?.destination;
        if (!host) { showLocalCopies(); return; }
        if (!menuEntry.isSymlink) { showLocalCopies({ profileId: hostId, host, path: menuEntry.path }); return; }
        void resolveRemoteLink(hostId, sessionId, menuEntry.path).then(result => {
          if (result.kind === "file") showLocalCopies({ profileId: hostId, host, path: result.path });
        }).catch(error => showRemoteError("Couldn't resolve symbolic link", error));
      } }] : []),
    ...(menuEntry.isDir && menuPaths.length === 1 ? [pinItem] : []),
    ...(menuEntry.isDir && !menuEntry.isSymlink && menuPaths.length === 1 ? [
      { id: "new-folder", label: "New folder", icon: "new-folder" as const, onSelect: () => showCreate(menuEntry.path, "folder") },
      { id: "new-file", label: "New file", icon: "new-file" as const, onSelect: () => showCreate(menuEntry.path, "file") },
    ] : []),
    { id: "entry-cut", icon: "cut", label: "Cut", onSelect: () => copySelection(menuPaths, "move") },
    { id: "copy", icon: "copy", label: "Copy", onSelect: () => copySelection(menuPaths) },
    // Same submenu ID as local entries so the menu visibility settings apply to both.
    { kind: "submenu", id: "entry-copy-as-text", label: "Copy as text", icon: "copy-text", items: [
      { id: "entry-copy-full-paths", label: menuEntries.length === 1 ? "Full path" : "Full paths", icon: "copy",
        onSelect: () => { void writeTextClipboard(menuEntries.map(entry => entry.path).join("\r\n")); } },
      { id: "entry-copy-file-names", label: menuEntries.length === 1 ? "File name" : "File names", icon: "copy",
        onSelect: () => { void writeTextClipboard(menuEntries.map(entry => entry.name).join("\r\n")); } },
    ] },
    { id: "entry-quick-move", label: "Quick Move…", icon: "paste-into-folder", onSelect: () => quickMove(menuEntries) },
    ...(menuEntry.isDir && !menuEntry.isSymlink && menuPaths.length === 1 ? [{ id: "paste", icon: "paste-into-folder" as const,
      label: "Paste into folder", disabled: !canPaste, onSelect: () => paste(menuEntry.path) }] : []),
    ...(settings.menuPaneTransfers ? buildPaneTransferItems(paneTransfer(menuPaths)) : []),
    ...buildEntryRenameItems({ target: menuEntry, hasTargets: true, multiple: menuPaths.length > 1,
      onRenameEntry: () => menuPaths.length === 1 ? ops.startRename(menuEntry) : ops.startBatchRename(entries.filter(entry => selection.selected.has(entry.path)))}),
    { id: "entry-delete", label: "Delete", icon: "delete", onSelect: () => ops.deleteEntries(menuEntries) },
    { kind: "divider", id: "entry-divider-properties" },
    { id: "entry-properties", label: "Properties", icon: "properties", disabled: menuPaths.length !== 1,
      onSelect: () => showRemoteProperties({ profileId: hostId, sessionId, path: menuEntry.path }) },
  ];
  return <div className="remote-entries" ref={container} tabIndex={-1} onKeyDown={onKeyDown}
    onScrollCapture={e => { if ((e.target as Element).matches(".list-body, .thumb-viewport")) props.onScrollTop?.((e.target as HTMLElement).scrollTop); }}>
    <Suspense fallback={null}>{props.viewMode === "list"
      ? <FileList {...common} list={{ onSortChange: props.onSort, categoryTinting: settings.categoryTinting, onVisibleEntries: setVisible,
          nameEllipsis: settings.gridNameEllipsis, hideExtension: settings.gridNameHideExtension }} />
      : <FileGrid {...common} grid={{ pane: props.pane, gridSize: settings.gridSize, gridAutoColumns: settings.gridAutoColumns,
          gridGap: settings.gridGap, gridShowSize: settings.gridShowSize, gridShowExtension: settings.gridShowExtension,
          gridNameEllipsis: settings.gridNameEllipsis, gridNameHideExtension: settings.gridNameHideExtension,
          onGridColumnsChange: n => { columns.current = n; } }}
          thumbs={{ thumbnailsEnabled: false, thumbnails: emptyPreviews, onRequestThumbs: noop,
            onVisibleEntries: setVisible, externalPreview: entry => preview(entry) || undefined,
            thumbnailFit: settings.thumbnailFit, thumbnailAppIcons: settings.thumbnailAppIcons, thumbnailFolders: false, thumbnailVideos: false,
            thumbnailSvgs: false, categoryTinting: settings.categoryTinting }} />}</Suspense>
    <ContextMenu open={!!menu} x={menu?.x ?? 0} y={menu?.y ?? 0} scrollContainer={container}
      onClose={() => setMenu(null)} items={withContextMenuShortcuts(menuItems, settings.keybinds)} />
  </div>;
}
