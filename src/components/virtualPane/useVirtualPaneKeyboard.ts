// Keyboard handling shared by panes whose folders are not on disk (remote and
// phone panes): arrow and Home/End selection, Enter to open, the context menu
// key, Backspace to go up, thumbnail resizing and type-to-select.
//
// Shortcuts that act on the selection (copy, delete and so on) differ per pane,
// so each pane passes its own handler. They also run while the pane's toolbar or
// breadcrumb has focus, through a window listener.
import { useEffect } from "react";
import type { KeyboardEvent, RefObject } from "react";
import { useTypeaheadSelection } from "@/hooks/ui/selection/useTypeaheadSelection";
import { moveFileSelection } from "@/hooks/ui/selection/moveFileSelection";
import type { ScrollAlignment } from "@/hooks/perf/scroll/useScrollRequest";
import { buildKeybindFromEvent } from "@/modules/keybinds";
import { resizeThumbnails } from "@/modules/resizeThumbnails";
import { getPaneSessionStore } from "@/modules/sessionStore";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import { useSettingsStore } from "@/modules/settings.store";
import { isEditableElement } from "@/lib";
import type { EntryItem } from "@/lib/entryItems";
import type { LinkedPane } from "@/lib/paneLink";
import { remoteParent } from "@/lib/remotePaths";
import type { ViewMode } from "@/types";
import { hasVisibleShortcutOverlay, isRemotePaneActive, isRemotePaneShortcutFocus } from "../remote/remotePaneKeyboard";
import type { PaneSelection } from "./useCachedPaneSelection";

type Options = {
  pane: LinkedPane;
  container: RefObject<HTMLDivElement | null>;
  items: EntryItem[];
  paths: string[];
  // The folder shown, as a display path; Backspace goes to its parent.
  path: string;
  viewMode: ViewMode;
  // Values that clear a half-typed type-to-select query when they change.
  typeaheadResetKeys: unknown[];
  selection: PaneSelection;
  requestScrollToIndex: (index: number, scopeKey?: string, alignment?: ScrollAlignment) => void;
  gridColumns: { current: number };
  // Returns true when the pane handled the key as a selection command.
  onSelectionShortcut: (event: globalThis.KeyboardEvent) => boolean;
  canBrowse: (path: string) => boolean;
  canShowMenu: (path: string) => boolean;
  onShowMenu: (path: string, x: number, y: number) => void;
  onOpenFile: (path: string) => void;
  onNavigate: (path: string) => void;
  onOpenTab: (path: string) => void;
  // Lets a pane ignore window keys while it owns them elsewhere, such as during a drag.
  ignoreWindowKey?: () => boolean;
};

// Select all with Ctrl+A, or clear the selection with a plain Escape.
export function handleSelectAllOrClear(event: globalThis.KeyboardEvent, selection: PaneSelection, entryPaths: string[]) {
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === "a") {
    selection.setSelection(entryPaths);
    return true;
  }
  if (key === "escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && selection.selected.size) {
    selection.clearSelection();
    return true;
  }
  return false;
}

// Returns the keydown handler for the pane's own element.
export function useVirtualPaneKeyboard(options: Options) {
  const { pane, container, selection, requestScrollToIndex, onSelectionShortcut, ignoreWindowKey } = options;
  const keybinds = useSettingsStore(state => state.keybinds);
  const handleTypeahead = useTypeaheadSelection({
    items: options.items,
    resetKeys: options.typeaheadResetKeys,
    onMatch: item => {
      selection.setSelection([item.path], item.path);
      requestScrollToIndex(item.index, undefined, options.viewMode === "list" ? "center" : "nearest");
      container.current?.focus({ preventScroll: true });
    },
  });

  // Shortcuts also apply while the pane's toolbar or breadcrumb has focus.
  useEffect(() => {
    const onWindowKey = (event: globalThis.KeyboardEvent) => {
      const active = document.activeElement;
      if (container.current?.contains(active)) return;
      if (ignoreWindowKey?.()) return;
      if (event.defaultPrevented || event.isComposing || isEditableElement(active)) return;
      if (!isRemotePaneActive(pane, useBottomPaneStore.getState().active) ||
          !isRemotePaneShortcutFocus(pane, active, document) || hasVisibleShortcutOverlay(document)) return;
      // Escape also clears the typeahead buffer, even when it clears a selection.
      if (event.key === "Escape") handleTypeahead(event);
      if (onSelectionShortcut(event)) {
        event.preventDefault(); event.stopPropagation(); return;
      }
      if (handleTypeahead(event)) event.preventDefault();
    };
    window.addEventListener("keydown", onWindowKey, true);
    return () => window.removeEventListener("keydown", onWindowKey, true);
  }, [container, onSelectionShortcut, handleTypeahead, ignoreWindowKey, pane]);

  return (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable=true]")) return;
    if (e.key === "Escape") handleTypeahead(e.nativeEvent);
    const { paths, viewMode } = options;
    const current = selection.getAnchorPath();
    const index = selection.getSelectionIndex();
    if (moveFileSelection(e.nativeEvent, viewMode, options.gridColumns.current, paths, index, selection.selectItem, requestScrollToIndex)) {
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (onSelectionShortcut(e.nativeEvent)) { e.preventDefault(); e.stopPropagation(); return; }
    const binding = buildKeybindFromEvent(e.nativeEvent);
    if (viewMode === "thumbs" && (binding === keybinds.increaseThumbnailSize || binding === keybinds.decreaseThumbnailSize)) {
      const store = getPaneSessionStore(pane);
      resizeThumbnails(binding === keybinds.increaseThumbnailSize ? 1 : -1, store, store.getState().activeTabId);
    } else if (e.key === "Home" || e.key === "End") {
      const next = e.key === "Home" ? 0 : paths.length - 1;
      if (!paths[next]) return;
      selection.selectItem(paths[next], next, e);
      requestScrollToIndex(next);
    } else if (e.key === "Enter" && current) {
      if (options.canBrowse(current)) (e.ctrlKey || e.metaKey ? options.onOpenTab : options.onNavigate)(current);
      else options.onOpenFile(current);
    } else if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && current && options.canShowMenu(current)) {
      const box = container.current?.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
      if (box) options.onShowMenu(current, box.left + 12, box.top + 12);
    } else if (handleTypeahead(e.nativeEvent)) {
      e.preventDefault(); e.stopPropagation(); return;
    } else if (e.key === "Backspace" && options.path !== "/") {
      options.onNavigate(remoteParent(options.path));
    } else return;
    e.preventDefault(); e.stopPropagation();
  };
}
