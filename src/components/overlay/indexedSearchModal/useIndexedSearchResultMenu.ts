// Adapt a single search result to the shared file/folder menu.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BeginFileActivity } from "@/hooks/domain/filesystem/useFileActivity";
import { appendWindowsMenuItem } from "@/hooks/ui/menus/appendWindowsMenuItem";
import { showEntryRenamePrompt } from "@/hooks/ui/menus/showEntryRenamePrompt";
import { useEntryMenuItems } from "@/hooks/ui/menus/useEntryMenuItems";
import { useWindowsContextMenu } from "@/hooks/ui/menus/useWindowsContextMenu";
import { isPreviewableEntry } from "@/lib";
import type { OpenNewTabOptions } from "@/hooks/domain/session/useTabSession";
import { applyContextMenuVisibility } from "@/lib/contextMenuVisibility";
import { useSettingsStore } from "@/modules";
import { showBottomPane } from "@/modules/bottomPaneStore";
import type { ContextMenuItem, EntryContextTarget, IndexedPathMatch } from "@/types";
import { indexedResultLocations } from "./indexedResultLocations";

export type IndexedSearchMenuActions = Pick<Parameters<typeof useEntryMenuItems>[0],
  "confirmDelete" | "menuShowConvert" | "onDeleteEntries" | "onPasteEntries" |
  "onMoveEntries" | "onOpenConvertModal" | "onQuickConvertImages"
> & {
  windowsMenuEnabled: boolean;
  beginFileActivity: BeginFileActivity;
  onShellCommand: () => void;
  onOpenFolder: (path: string) => void;
  onOpenFolderNewTab: (path: string, options?: OpenNewTabOptions) => void;
  onRename: (path: string, name: string) => Promise<unknown>;
};

type MenuPoint = { x: number; y: number; focusFirstItem?: boolean };
type MenuRequest = MenuPoint & { path: string };

type Options = {
  visible: boolean;
  results: IndexedPathMatch[];
  actions: IndexedSearchMenuActions;
  closeSearch: () => void;
  openResult: (result: IndexedPathMatch) => void;
  openGallery: (path: string) => void;
  selectResult: (result: IndexedPathMatch) => void;
  selectResultForCopy: (result: IndexedPathMatch) => void;
  copyPaths: ReadonlySet<string> | null;
};

const toTarget = (result: IndexedPathMatch): EntryContextTarget => ({
  path: result.path,
  name: result.name,
  isDir: result.kind === "directory",
});

export const useIndexedSearchResultMenu = ({
  visible, results, actions, closeSearch, openResult, openGallery, selectResult, selectResultForCopy, copyPaths,
}: Options) => {
  const menuUseWindowsForItems = useSettingsStore((state) => state.menuUseWindowsForItems);
  const includeAudio = useSettingsStore((state) => state.galleryAudio);
  const hiddenMenuActions = useSettingsStore((state) => state.hiddenContextMenuActions);
  const [request, setRequest] = useState<MenuRequest | null>(null);
  const result = visible && request ? results.find(({ path }) => path === request.path) : undefined;
  const target = useMemo(() => result ? toTarget(result) : null, [result]);
  const textCopyTargets = useMemo(
    () => result && copyPaths?.has(result.path) ? results.filter(({ path }) => copyPaths.has(path)) : undefined,
    [copyPaths, result, results],
  );
  const close = useCallback(() => setRequest(null), []);
  const openWindowsMenu = useWindowsContextMenu({
    enabled: actions.windowsMenuEnabled,
    beginFileActivity: actions.beginFileActivity,
    closeContextMenu: close,
    onCommand: actions.onShellCommand,
  });

  useEffect(() => {
    if (request && !result) close();
  }, [close, request, result]);

  const openNativeMenu = (entry: EntryContextTarget, point: MenuPoint, extended: boolean) =>
    openWindowsMenu({ paths: [entry.path] }, point, extended,
      isPreviewableEntry(entry, includeAudio) ? () => openGallery(entry.path) : undefined);

  const openAt = (match: IndexedPathMatch, point: MenuPoint, extended: boolean) => {
    if (copyPaths?.has(match.path)) selectResult(match);
    else selectResultForCopy(match);
    if ((extended || menuUseWindowsForItems) && openNativeMenu(toTarget(match), point, extended)) return;
    setRequest({ path: match.path, ...point });
  };

  const { onOpenFolder, onOpenFolderNewTab } = actions;
  const extraOpenItems = useMemo<ContextMenuItem[]>(() => {
    if (!result) return [];
    if (result.kind === "directory") {
      return [{
        id: "indexed-open-current-tab",
        label: "Open in current tab",
        icon: "open-folder",
        onSelect: () => { closeSearch(); onOpenFolder(result.path); },
      }];
    }
    const locations = indexedResultLocations(result, results, copyPaths);
    if (!locations.length) return [];
    const plural = locations.length > 1;
    const openLocations = (background: boolean) => {
      if (!background) closeSearch();
      locations.forEach(({ folder, paths }, index) => {
        onOpenFolderNewTab(folder, { revealPath: paths, background: background || index > 0 });
      });
    };
    return [{
      id: "indexed-open-containing-folder",
      label: plural ? "Open containing folders" : "Open containing folder",
      icon: "open-folder",
      onSelect: () => openLocations(false),
    }, {
      id: "indexed-open-containing-folder-background",
      label: plural ? "Open containing folders in background" : "Open containing folder in background",
      icon: "open-new-tab",
      onSelect: () => openLocations(true),
    }];
  }, [onOpenFolder, onOpenFolderNewTab, closeSearch, copyPaths, result, results]);

  const openTarget = () => { if (result) openResult(result); };
  const items = useEntryMenuItems({
    ...actions,
    target,
    extraOpenItems,
    onOpenEntry: openTarget,
    onOpenDir: openTarget,
    onOpenGallery: openGallery,
    onRenameEntry: (entry) => showEntryRenamePrompt(entry, actions.onRename),
    otherPane: { label: "Open in bottom pane", open: (path) => { closeSearch(); showBottomPane(path); } },
    showClipboardShortcuts: false,
    textCopyTargets,
  });

  const onOpenNative = () => Boolean(target && request && openNativeMenu(target, request, false));
  const withNativeMenu = target && actions.windowsMenuEnabled
    ? appendWindowsMenuItem(items, onOpenNative)
    : items;
  const menuItems = applyContextMenuVisibility(withNativeMenu, hiddenMenuActions);

  return {
    openAt,
    props: {
      open: Boolean(target && menuItems.length),
      items: menuItems,
      x: request?.x ?? 0,
      y: request?.y ?? 0,
      focusFirstItem: request?.focusFirstItem,
      onClose: close,
      onOpenNative,
    },
  };
};
