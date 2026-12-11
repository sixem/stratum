// Show a phone folder with the explorer's list and grid. Phone panes are read-only:
// items can be opened, copied to the Windows clipboard or dragged out, never changed.
import { Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { FileGrid, FileList } from "../explorer/folderRenderers";
import { ContextMenu } from "../overlay/ContextMenu";
import { buildEntryItems } from "@/lib/entryItems";
import { useScrollRequest } from "@/hooks/perf/scroll/useScrollRequest";
import { useDragOutHandler } from "@/hooks/ui/inputs/useDragOutHandler";
import { shallow } from "zustand/shallow";
import { useSettingsStore } from "@/modules/settings.store";
import { refreshFileClipboard, writeTextClipboard } from "@/modules/clipboardStore";
import { usePromptStore } from "@/modules/promptStore";
import { withContextMenuShortcuts } from "@/hooks/ui/menus/contextMenuShortcuts";
import { buildEntryOpenItems } from "@/hooks/ui/menus/entryMenu/buildEntryOpenItems";
import { copyDeviceItems, openDeviceItem, startDeviceDrag, type DeviceEntry, type DeviceRef } from "@/api/devices";
import type { LinkedPane } from "@/lib/paneLink";
import type { ContextMenuItem, SortState, ViewMode } from "@/types";
import { toMessage } from "@/lib/fsUtils";
import { staticLookupSource } from "@/lib/lookupStore";
import { remoteParent } from "@/lib/remotePaths";
import { remoteScrollCache } from "../remote/remoteViewCache";
import { selectedRemoteEntries } from "../remote/remoteSelection";
import { useCachedPaneSelection } from "../virtualPane/useCachedPaneSelection";
import { selectPaneViewSettings } from "../virtualPane/paneViewSettings";
import { handleSelectAllOrClear, useVirtualPaneKeyboard } from "../virtualPane/useVirtualPaneKeyboard";

type Props = {
  device: DeviceRef;
  entries: DeviceEntry[];
  pane: LinkedPane;
  tabId: string;
  path: string;
  search: string;
  viewMode: ViewMode;
  sort: SortState;
  onSelection: (selected: Set<string>) => void;
  onSort: (sort: SortState) => void;
  onNavigate: (path: string) => void;
  onOpenTab: (path: string) => void;
  onRefresh: () => void;
  scrollTop?: number;
  onScrollTop?: (top: number) => void;
};

const emptyPaths = new Set<string>();
const emptyPreviews = staticLookupSource(new Map<string, string>());
const noop = () => {};
const listingMetadata = async () => [];
const noActivity = () => noop;

const showDeviceError = (title: string, error: unknown, fallback: string) =>
  usePromptStore.getState().showPrompt({ title, content: toMessage(error, fallback), confirmLabel: "OK", cancelLabel: null });

export function DeviceEntries(props: Props) {
  const { device, path, onSelection } = props;
  const settings = useSettingsStore(selectPaneViewSettings, shallow);
  const parent = settings.showParentEntry && !props.search.trim() && props.entries.length > 0 && path !== "/" ? remoteParent(path) : null;
  const items = useMemo(() => buildEntryItems(props.entries, parent), [props.entries, parent]);
  const paths = useMemo(() => items.map(item => item.type === "parent" ? item.path : item.entry.path), [items]);
  const entryByPath = useMemo(() => new Map(props.entries.map(entry => [entry.path, entry])), [props.entries]);
  const entryMetaSource = useMemo(() => staticLookupSource(entryByPath), [entryByPath]);
  const key = JSON.stringify([device.name, path]);
  const selectionKey = JSON.stringify(["device", props.tabId, device.name, path]);
  const container = useRef<HTMLDivElement>(null);
  const selection = useCachedPaneSelection(paths, key, selectionKey);
  useLayoutEffect(() => { onSelection(selection.selected); }, [onSelection, selection.selected]);

  const copySelection = useCallback((selectedPaths: Iterable<string>) => {
    const targets = selectedRemoteEntries(selectedPaths, entryByPath).map(entry => entry.path);
    if (!targets.length) return;
    void copyDeviceItems(device, targets).then(
      () => refreshFileClipboard().catch(noop),
      error => showDeviceError("Couldn't copy items", error, "Windows couldn't copy the items from the phone."));
  }, [device, entryByPath]);
  const openFile = useCallback((target: string) => {
    const entry = entryByPath.get(target);
    if (!entry || entry.isDir) return;
    void openDeviceItem(device, target).catch(error => showDeviceError("Couldn't open file", error, "Windows couldn't open the file."));
  }, [device, entryByPath]);
  const browsable = (target: string) => target === parent || Boolean(entryByPath.get(target)?.isDir);
  // Native drags offer the items as the Shell does; drop targets can only copy them.
  const startNativeDrag = useCallback((dragged: string[], id: number) => startDeviceDrag(device, dragged, id), [device]);
  const startDrag = useDragOutHandler({ beginFileActivity: noActivity, viewParentPath: parent, onRefresh: noop, start: startNativeDrag });

  const { scrollRequest, requestScrollToIndex } = useScrollRequest();
  const columns = useRef(1);
  const handleSelectionShortcut = useCallback((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return false;
    const pressed = event.key.toLowerCase();
    const plainCtrl = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
    if (plainCtrl && pressed === "c" && selection.selected.size) {
      copySelection(selection.selected);
      return true;
    }
    return handleSelectAllOrClear(event, selection, props.entries.map(entry => entry.path));
  }, [copySelection, props.entries, selection.selected, selection.setSelection, selection.clearSelection]);
  const [menu, setMenu] = useState<{ path?: string; x: number; y: number } | null>(null);
  const showMenu = (event: PointerEvent, target: { path: string }) => {
    if (target.path === parent || !entryByPath.has(target.path)) return;
    if (!selection.selected.has(target.path)) selection.setSelection([target.path]);
    setMenu({ path: target.path, x: event.clientX, y: event.clientY });
  };
  const onKeyDown = useVirtualPaneKeyboard({
    pane: props.pane, container, items, paths, path, viewMode: props.viewMode,
    typeaheadResetKeys: [key, props.search, props.viewMode], selection, requestScrollToIndex, gridColumns: columns,
    onSelectionShortcut: handleSelectionShortcut, canBrowse: browsable, canShowMenu: target => entryByPath.has(target),
    onShowMenu: (target, x, y) => setMenu({ path: target, x, y }),
    onOpenFile: openFile, onNavigate: props.onNavigate, onOpenTab: props.onOpenTab,
  });

  const scrollKey = JSON.stringify(["device", props.tabId, device.name, path, props.sort.key, props.sort.dir, props.viewMode]);
  const common = {
    // "remote" keeps the views from looking up Windows icons for paths that aren't files on disk.
    view: { remote: true, currentPath: path, entryByPath, items, loading: false, searchQuery: props.search, sortState: props.sort,
      viewKey: key, scrollRestoreKey: scrollKey, scrollRestoreTop: remoteScrollCache.get(scrollKey) ?? props.scrollTop ?? 0, scrollRequest,
      removalScope: JSON.stringify([selectionKey, props.search, props.sort.key, props.sort.dir]),
      smoothScroll: settings.smoothScroll, canGoUp: path !== "/", onGoUp: () => props.onNavigate(remoteParent(path)) },
    selection: { selectedPaths: selection.selected, pendingDeletePaths: emptyPaths, pendingTransferPaths: emptyPaths,
      onSelectItem: selection.selectItem, onSetSelection: selection.setSelection, onClearSelection: selection.clearSelection },
    navigation: { canBrowseEntry: browsable, onOpenDir: props.onNavigate, onOpenDirNewTab: props.onOpenTab,
      onOpenEntry: (target: string) => { if (browsable(target)) props.onNavigate(target); else openFile(target); } },
    metadata: { entryMeta: entryMetaSource, onRequestMeta: listingMetadata },
    rename: { renameTargetPath: null, renameValue: "", onRenameChange: noop, onRenameCommit: noop, onRenameCancel: noop },
    contextMenu: { onEntryContextMenu: showMenu,
      onContextMenuDown: (event: PointerEvent) => event.preventDefault(),
      onContextMenu: (event: PointerEvent) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); } },
    preview: {},
    dragDrop: { onStartDragOut: startDrag, dropTargetPath: null },
  };

  const menuEntry = menu?.path ? entryByPath.get(menu.path) : undefined;
  const menuEntries = !menuEntry ? [] : selection.selected.has(menuEntry.path)
    ? selectedRemoteEntries(selection.selected, entryByPath) : [menuEntry];
  const menuItems: ContextMenuItem[] = !menu ? [] : !menuEntry ? [
    { id: "device-refresh", label: "Refresh", icon: "refresh", onSelect: props.onRefresh },
  ] : [
    ...buildEntryOpenItems({ target: menuEntry, targetCount: menuEntries.length, onOpenEntry: openFile,
      onOpenDir: props.onNavigate, onOpenDirNewTab: props.onOpenTab }),
    { id: "copy", icon: "copy", label: "Copy", onSelect: () => copySelection(menuEntries.map(entry => entry.path)) },
    // Same submenu ID as local entries so the menu visibility settings apply to both.
    { kind: "submenu", id: "entry-copy-as-text", label: "Copy as text", icon: "copy-text", items: [
      { id: "entry-copy-file-names", label: menuEntries.length === 1 ? "File name" : "File names", icon: "copy",
        onSelect: () => { void writeTextClipboard(menuEntries.map(entry => entry.name).join("\r\n")); } },
    ] },
  ];
  return <div className="remote-entries" ref={container} tabIndex={-1} onKeyDown={onKeyDown}
    onScrollCapture={e => {
      if (!(e.target as Element).matches(".list-body, .thumb-viewport")) return;
      const top = (e.target as HTMLElement).scrollTop;
      remoteScrollCache.set(scrollKey, top, 1);
      props.onScrollTop?.(top);
    }}>
    <Suspense fallback={null}>{props.viewMode === "list"
      ? <FileList {...common} list={{ onSortChange: props.onSort, categoryTinting: settings.categoryTinting,
          nameEllipsis: settings.gridNameEllipsis, hideExtension: settings.gridNameHideExtension }} />
      : <FileGrid {...common} grid={{ pane: props.pane, gridSize: settings.gridSize, gridAutoColumns: settings.gridAutoColumns,
          gridGap: settings.gridGap, gridShowSize: settings.gridShowSize, gridShowExtension: settings.gridShowExtension,
          gridNameEllipsis: settings.gridNameEllipsis, gridNameHideExtension: settings.gridNameHideExtension,
          onGridColumnsChange: n => { columns.current = n; } }}
          thumbs={{ thumbnailsEnabled: false, thumbnails: emptyPreviews, onRequestThumbs: noop,
            thumbnailFit: settings.thumbnailFit, thumbnailAppIcons: false, thumbnailFolders: false, thumbnailVideos: false,
            thumbnailSvgs: false, categoryTinting: settings.categoryTinting }} />}</Suspense>
    <ContextMenu open={!!menu} x={menu?.x ?? 0} y={menu?.y ?? 0} scrollContainer={container}
      onClose={() => setMenu(null)} items={withContextMenuShortcuts(menuItems, settings.keybinds)} />
  </div>;
}
