// Coordinates selection, typeahead navigation, and grid column tracking for the file view.
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { ViewMode } from "@/types";
import type { NavigationReveal } from "@/types/tabs";
import type { ScrollAlignment } from "@/hooks/perf/scroll";
import { folderPathKey } from "@/lib";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import { useQuickMoveSession } from "@/modules/quickMoveSession";
import type { FileViewModel } from "./useFileViewModel";
import { FolderSelectionCache } from "./folderSelectionCache";
import { useNavigationReveal } from "./useNavigationReveal";
import { useFileViewSelection } from "../selection/useFileViewSelection";
import { useTypeaheadSelection } from "../selection/useTypeaheadSelection";

type UseFileViewInteractionsOptions = {
  viewModel: FileViewModel;
  tabs: readonly { id: string }[];
  activeTabId: string | null;
  currentPath: string;
  navigationRevealPath: NavigationReveal | null;
  deferredSearchValue: string;
  viewMode: ViewMode;
  previewOpenRef: RefObject<boolean>;
  blockReveal: boolean;
  loading: boolean;
  settingsOpen: boolean;
  promptOpen: boolean;
  contextMenuOpen: boolean;
  mainRef: RefObject<HTMLElement | null>;
  requestScrollToIndex: (index: number, alignment?: ScrollAlignment) => void;
};

export const useFileViewInteractions = ({
  viewModel,
  tabs,
  activeTabId,
  currentPath,
  navigationRevealPath,
  deferredSearchValue,
  viewMode,
  previewOpenRef,
  blockReveal,
  loading,
  settingsOpen,
  promptOpen,
  contextMenuOpen,
  mainRef,
  requestScrollToIndex,
}: UseFileViewInteractionsOptions) => {
  const gridColumnsRef = useRef(1);
  const handleGridColumnsChange = useCallback((columns: number) => {
    gridColumnsRef.current = columns;
  }, []);
  const pathKey = folderPathKey(currentPath);
  const selectionScopeKey =
    activeTabId && pathKey ? `${activeTabId}:${pathKey}` : null;
  const selectionResetKey = `${activeTabId ?? "none"}:${currentPath}`;
  // Reuse the shared view model so selection + typeahead stay in sync.
  const {
    selected,
    selectItem,
    clearSelection,
    setSelection,
    selectionItems,
    getSelectionIndex,
    getSelectionTarget,
    getSelectionSnapshot,
    handleSelectItem,
  } = useFileViewSelection({
    viewModel,
    resetKey: selectionResetKey,
  });
  const [cache] = useState(() => new FolderSelectionCache());
  const activeScopeRef = useRef<{ key: string; tabId: string } | null>(null);
  const pendingRestoreScopeRef = useRef<string | null>(null);
  const pendingRestoreRef = useRef<ReadonlySet<string> | undefined>(undefined);

  useEffect(() => {
    const previousScope = activeScopeRef.current;
    if ((previousScope?.key ?? null) === selectionScopeKey) return;
    if (previousScope && tabs.some(tab => tab.id === previousScope.tabId)) {
      cache.save(previousScope.key, previousScope.tabId, selected);
    }
    activeScopeRef.current = selectionScopeKey && activeTabId ? { key: selectionScopeKey, tabId: activeTabId } : null;
    pendingRestoreScopeRef.current = selectionScopeKey;
    pendingRestoreRef.current = selectionScopeKey ? cache.take(selectionScopeKey) : undefined;
  }, [activeTabId, cache, selected, selectionScopeKey, tabs]);

  useEffect(() => { cache.retainTabs(tabs); }, [cache, tabs]);

  useEffect(() => {
    if (!selectionScopeKey) return;
    if (pendingRestoreScopeRef.current !== selectionScopeKey) return;
    const pendingSelection = pendingRestoreRef.current;
    if (!pendingSelection) return;
    if (loading) return;
    const validPaths = Array.from(pendingSelection).filter(path => viewModel.indexMap.has(path));
    if (!navigationRevealPath && validPaths.length > 0) {
      setSelection(validPaths, validPaths[validPaths.length - 1]);
    }
    // One-shot restore: once applied (or discarded), wait until this scope is left again.
    pendingRestoreRef.current = undefined;
    pendingRestoreScopeRef.current = null;
  }, [loading, navigationRevealPath, selectionScopeKey, setSelection, viewModel.indexMap]);

  useNavigationReveal({
    path: navigationRevealPath,
    viewKey: selectionResetKey,
    loading,
    viewModel,
    setSelection,
    scrollToIndex: requestScrollToIndex,
  });

  const handleTypeaheadMatch = useCallback(
    (item: { path: string; index: number }) => {
      setSelection([item.path], item.path);
      requestScrollToIndex(item.index, viewMode === "list" ? "center" : "nearest");
    },
    [requestScrollToIndex, setSelection, viewMode],
  );

  const shouldHandleTypeahead = useCallback(
    (activeElement: Element | null) => {
      if (settingsOpen || contextMenuOpen || promptOpen) return false;
      if (useQuickMoveSession.getState().request) return false;
      if (useBottomPaneStore.getState().active) return false;
      // Block typeahead while quick preview is active to avoid stealing focus.
      if (previewOpenRef.current) return false;
      if (loading || blockReveal) return false;
      const main = mainRef.current;
      if (!main) return false;
      // The folder map runs its own type-ahead over the folders it shows.
      if (main.querySelector(".folder-map")) return false;
      const hasMainFocus = Boolean(activeElement && main.contains(activeElement));
      const isRootFocus =
        !activeElement ||
        activeElement === document.body ||
        activeElement === document.documentElement;
      if (!hasMainFocus && !isRootFocus) {
        // Keep focus in the view so typeahead navigation is predictable.
        main.focus({ preventScroll: true });
      }
      return true;
    },
    [blockReveal, contextMenuOpen, loading, mainRef, previewOpenRef, promptOpen, settingsOpen],
  );

  const handleTypeahead = useTypeaheadSelection({
    items: viewModel.items,
    onMatch: handleTypeaheadMatch,
    shouldHandle: shouldHandleTypeahead,
    resetKeys: [activeTabId, currentPath, deferredSearchValue, viewMode],
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (handleTypeahead(event)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleTypeahead]);

  return {
    gridColumnsRef,
    handleGridColumnsChange,
    selected,
    selectItem,
    clearSelection,
    setSelection,
    selectionItems,
    getSelectionIndex,
    getSelectionTarget,
    getSelectionSnapshot,
    handleSelectItem,
  };
};
