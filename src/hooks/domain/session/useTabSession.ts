import { applyRemoteChange, openRemoteTab } from "@/modules/remoteTabs";
import { clearGalleryReveal, queueRemoteGalleryReveal, useGalleryReveal } from "@/modules/galleryReveal";
import { setBottomPaneActive } from "@/modules/bottomPaneStore";
import { navigateRemoteTab } from "@/lib/remoteNavigation";
import { navigateDeviceTab } from "@/lib/deviceNavigation";
import { updateDeviceTab } from "@/modules/deviceTabs";
// Orchestrates tab state, view settings, and navigation flows.
import { useCallback, useLayoutEffect, useMemo } from "react";
import { shallow } from "zustand/shallow";
import type { ListDirOptions, SortState, Tab, ViewMode } from "@/types";
import type { NavigationReveal, TabHistoryDirection } from "@/types/tabs";
import { DEFAULT_TAB_STATE, makeDebug, folderPathKey, getNextTrailPath } from "@/lib";
import { useSessionStore } from "@/modules";
import { createSessionTab, createTerminalSessionTab, useBottomSessionStore } from "@/modules/sessionStore";
import { registerShellNavigation, rememberShellDirectory } from "@/modules/terminalSplit";
import { resolveDefaultViewMode, useSettingsStore } from "@/modules/settings.store";
import { beginLinkedNavigation, registerPaneLinkReceiver } from "@/modules/paneLinkNavigation";
import type { LinkedNavigation } from "@/modules/paneLinkNavigation";
import type { LoadDirOptions } from "@/hooks/domain/filesystem/fileManager.types";
import { useTabHistory } from "./tabHistory";
import { visitPath } from "@/lib/tabHistoryStacks";
import type { FolderMapVisit } from "@/types/tabs";
import { removeRecentJump, usePendingJump, useRecentJumps } from "./tabNavigation";
import { useTabPersistence } from "./useTabPersistence";
import { useTabLifecycle, type SwitchToTab } from "./useTabLifecycle";
import { clearTabReveal, queueTabReveal } from "./pendingTabReveal";

type TabSessionOptions = {
  useStore?: typeof useSessionStore;
  currentPath: string;
  loadingPath: string | null;
  loadDir: (path: string, options?: LoadDirOptions) => Promise<void>;
  clearDir: (options?: { silent?: boolean }) => void;
  keepFilterOnNavigation: boolean;
};

const log = makeDebug("tabs");

export type OpenNewTabOptions = {
  background?: boolean;
  revealPath?: NavigationReveal;
};

export const useTabSession = ({
  useStore = useSessionStore,
  currentPath,
  loadingPath,
  loadDir,
  clearDir,
  keepFilterOnNavigation,
}: TabSessionOptions) => {
  const pane = useStore === useBottomSessionStore ? "bottom" : "main";
  const galleryReveal = useGalleryReveal(state => state.request?.pane === pane ? state.request : null);
  const defaultViewMode = useSettingsStore(resolveDefaultViewMode);
  const recentJumpsLimit = useSettingsStore((state) => state.sidebarRecentLimit);
  const newTabSort = useSettingsStore((state) => state.newTabSort);
  const {
    tabs,
    activeTabId,
    restoreRevision,
    setTabs,
    setTabSearch,
    setActiveTabId,
    setRecentJumps,
    setTabScrollTop,
  } = useStore(
    (state) => ({
      tabs: state.tabs,
      activeTabId: state.activeTabId,
      restoreRevision: state.restoreRevision,
      setTabs: state.setTabs,
      setTabSearch: state.setTabSearch,
      setActiveTabId: state.setActiveTabId,
      setRecentJumps: state.setRecentJumps,
      setTabScrollTop: state.setTabScrollTop,
    }),
    shallow,
  );

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [activeTabId, tabs],
  );
  const viewMode = activeTab?.viewMode ?? defaultViewMode;
  const sortState = activeTab?.sort ?? newTabSort ?? DEFAULT_TAB_STATE.sort;
  // Keep search filters tied to their owning tab.
  const searchValue = activeTab?.search ?? DEFAULT_TAB_STATE.search;
  const safeRecentLimit = Number.isFinite(recentJumpsLimit)
    ? Math.max(1, Math.round(recentJumpsLimit))
    : 1;

  const visibleRecentJumps = useRecentJumps(safeRecentLimit);

  const pathForHistory = loadingPath ?? (activeTab?.path || currentPath);
  // History and pending-jump tracking live in focused hooks to keep this file readable.
  const { canGoBack, canGoForward, recordHistory: pushHistory, getHistoryPaths, jumpHistory, takeHistory, restoreHistory } =
    useTabHistory({ tabs, activeTabId });
  const mapAt = useCallback((id: string, path: string) => {
    const visit = useStore.getState().tabs.find(tab => tab.id === id)?.mapVisit;
    return visit && folderPathKey(visit.path) === folderPathKey(path) ? visit : undefined;
  }, [useStore]);
  const setMapVisit = useCallback((id: string, visit?: FolderMapVisit) => {
    setTabs(tabs => {
      const tab = tabs.find(tab => tab.id === id);
      return tab && tab.mapVisit !== visit
        ? tabs.map(item => item === tab ? { ...tab, mapVisit: visit } : item) : tabs;
    });
  }, [setTabs]);
  const recordHistory = useCallback((id: string, from: string, to: string, listing = false) => {
    const map = mapAt(id, from);
    if (map && !listing && folderPathKey(from) === folderPathKey(to)) return;
    pushHistory(id, map ?? from, to);
    if (map) setMapVisit(id, listing ? undefined : { path: to, id: crypto.randomUUID() });
  }, [mapAt, pushHistory, setMapVisit]);
  const { queuePendingJump, shouldSyncEmptyTab } = usePendingJump({
    activeTabId,
    currentPath,
    recentLimit: safeRecentLimit,
  });
  const { emptyTabIdsRef, pendingNavigationRef, restoringTabs } = useTabPersistence({
    tabs,
    activeTabId,
    activeTab,
    currentPath,
    loadingPath,
    sortState,
    searchValue,
    loadDir,
    clearDir,
    restoreRevision,
    setTabs,
    setRecentJumps,
    recentLimit: safeRecentLimit,
    shouldSyncEmptyTab,
  });
  // A host picker can activate a tab without going through the local navigator.
  // Cancel any in-flight Windows listing and detach its watcher before paint.
  const activeRemoteId = activeTab?.kind === "remote" || activeTab?.kind === "device" ? activeTab.id : null;
  useLayoutEffect(() => {
    if (!activeRemoteId) return;
    pendingNavigationRef.current = null;
    clearDir({ silent: true });
  }, [activeRemoteId, clearDir, pendingNavigationRef]);
  // The folder snapshot can commit one render before its tab is persisted.
  // Keep the submitted target in the address bar across both renders.
  const pendingNavigation = restoringTabs ? null : pendingNavigationRef.current;
  const requestedPath = pendingNavigation?.path;
  const requestedPathIsDisplayed = requestedPath &&
    folderPathKey(requestedPath) === folderPathKey(currentPath);
  // The outgoing loader can still report a path until the restore layout effect runs.
  const displayPath = restoringTabs ? activeTab?.path ?? "" : loadingPath ?? (
    requestedPathIsDisplayed ? currentPath : activeTab?.path || currentPath
  );
  // Look up cached results with the destination filter while the tab still shows its old search.
  const displaySearch = requestedPath === displayPath && pendingNavigation?.resetFilter
    ? ""
    : searchValue;
  const navigationRevealPath = pendingNavigation?.revealPath &&
    !(pendingNavigation.waitForListing && loadingPath) &&
    folderPathKey(pendingNavigation.path) === folderPathKey(displayPath)
    ? pendingNavigation.revealPath
    : null;

  const ensureActiveTab = useCallback(
    (path: string) => {
      if (activeTab?.kind === "folder") return activeTab.id;
      const next = createSessionTab(path, { sort: sortState, search: activeTab?.terminal ? "" : searchValue });
      const session = useStore.getState();
      session.updateSession({ tabs: [...session.tabs, next], activeTabId: next.id });
      return next.id;
    },
    [activeTab, searchValue, sortState, useStore],
  );

  const performNavigation = useCallback(
    (
      target: string,
      options: LoadDirOptions | undefined,
      source: "navigate" | "switch",
      tabId: string | null,
      details?: { linked?: LinkedNavigation; revealPath?: NavigationReveal; resetFilter?: boolean },
    ) => {
      const { linked, revealPath: entryToReveal } = details ?? {};
      if (tabId && source === "navigate" && !entryToReveal) clearTabReveal(tabId);
      if (!target) {
        pendingNavigationRef.current = null;
        clearDir();
        return;
      }
      const tab = useStore.getState().tabs.find(({ id }) => id === tabId);
      const shouldResetFilter = details?.resetFilter ?? (source === "navigate" && !keepFilterOnNavigation);
      const resetFilter = shouldResetFilter
        && tab?.search && options?.search === undefined
        && folderPathKey(tab.path) !== folderPathKey(target)
        ? { tabId: tab.id, previousSearch: tab.search }
        : undefined;
      // On an upward navigation, reveal the first folder on the way back to
      // the listing we are leaving, including when skipping several ancestors.
      const revealPath = entryToReveal ?? (source === "navigate" && tabId === activeTabId
        ? getNextTrailPath(target, currentPath)
        : null);
      const notifyLink = !linked && source === "navigate" ? beginLinkedNavigation(pane, tabId, target) : undefined;
      const prepare = () => {
        if (source === "navigate" && tabId) {
          emptyTabIdsRef.current.delete(tabId);
          if (linked) recordHistory(tabId, currentPath, target);
        }
        pendingNavigationRef.current = {
          tabId, path: target, sort: options?.sort, search: options?.search,
          resetFilter, revealPath, waitForListing: Boolean(entryToReveal), notifyLink,
        };
        queuePendingJump(target, source, tabId);
      };
      const nextSort = options?.sort ?? tab?.sort ?? sortState;
      const nextSearch = resetFilter ? "" : options?.search ?? tab?.search ?? searchValue;
      if (!linked) prepare();
      void loadDir(target, {
        ...options, sort: nextSort, search: nextSearch,
        force: entryToReveal ? true : options?.force,
        linked: linked ? { ...linked, onCommit: prepare } : undefined,
      });
    },
    [
      activeTabId, clearDir, currentPath, emptyTabIdsRef, keepFilterOnNavigation, loadDir, pane, pendingNavigationRef,
      queuePendingJump, recordHistory, searchValue, sortState, useStore,
    ],
  );

  useLayoutEffect(() => registerPaneLinkReceiver(pane, (target, linked) => {
    const session = useStore.getState();
    const tab = session.tabs.find(({ id }) => id === session.activeTabId);
    if (tab?.kind === "folder" && folderPathKey(tab.path) === folderPathKey(currentPath)) {
      performNavigation(target, undefined, "navigate", tab.id, { linked });
    }
  }), [currentPath, pane, performNavigation, useStore]);

  const jumpTo = useCallback(
    (path: string, options?: ListDirOptions, listing = false) => {
      const resolvedTabId = ensureActiveTab(path);
      if (resolvedTabId) recordHistory(resolvedTabId, pathForHistory, path, listing);
      performNavigation(path, options, "navigate", resolvedTabId);
    },
    [ensureActiveTab, pathForHistory, performNavigation, recordHistory],
  );
  // Only an explicit request to browse the listing leaves a map visit.
  const browseTo = useCallback((path: string, intent?: "listing") => jumpTo(path, undefined, intent === "listing"), [jumpTo]);

  useLayoutEffect(() => registerShellNavigation(pane, (tab, path) => {
    if (folderPathKey(tab.path) === folderPathKey(path)) return;
    recordHistory(tab.id, tab.path, path);
    if (useStore.getState().activeTabId !== tab.id) {
      rememberShellDirectory(pane, tab.id, path);
    } else {
      performNavigation(path, undefined, "navigate", tab.id);
    }
  }), [pane, performNavigation, recordHistory, useStore]);

  const updateActiveTab = useCallback(
    (patch: Partial<Pick<Tab, "viewMode" | "sort" | "mapVisit">>) => {
      if (!activeTabId) return;
      setTabs((prev) =>
        prev.map((tab) => (tab.id === activeTabId ? { ...tab, ...patch } : tab)),
      );
    },
    [activeTabId, setTabs],
  );

  const openEmptyTab = useCallback((initialView?: ViewMode, terminalDirectory?: string) => {
    log("new tab -> empty");
    const nextTab = terminalDirectory === undefined
      ? createSessionTab("", { sort: sortState }) : createTerminalSessionTab(terminalDirectory);
    if (initialView) nextTab.viewMode = initialView;
    emptyTabIdsRef.current.add(nextTab.id);
    pendingNavigationRef.current = null;
    const session = useStore.getState();
    session.updateSession({ tabs: [...session.tabs, nextTab], activeTabId: nextTab.id });
    clearDir({ silent: true });
  }, [clearDir, emptyTabIdsRef, pendingNavigationRef, sortState, useStore]);

  const newPowerShellTab = () => openEmptyTab(undefined, activeTab?.terminal?.directory ?? displayPath);
  const newTab = useCallback(() => openEmptyTab(), [openEmptyTab]);

  const setViewMode = useCallback(
    (nextView: ViewMode) => {
      log("view mode -> %s", nextView);
      const settings = useSettingsStore.getState();
      if (settings.lastUsedViewMode !== nextView) settings.updateSettings({ lastUsedViewMode: nextView });
      if (activeTab?.kind === "remote" && activeTab.mapVisit) {
        setTabs(tabs => tabs.map(tab => tab.id === activeTab.id && tab.kind === "remote"
          ? { ...navigateRemoteTab(tab, { path: tab.remote.path, intent: "listing" }), viewMode: nextView } : tab));
      } else if (activeTabId) {
        if (activeTab?.mapVisit) pushHistory(activeTabId, activeTab.mapVisit, activeTab.path);
        updateActiveTab({ viewMode: nextView, mapVisit: undefined });
      }
      else if (viewMode !== nextView) openEmptyTab(nextView);
    },
    [activeTab, activeTabId, openEmptyTab, pushHistory, setTabs, updateActiveTab, viewMode],
  );

  const setSort = useCallback(
    (sort: SortState) => {
      log("sort -> %s/%s", sort.key, sort.dir);
      updateActiveTab({ sort });
    },
    [updateActiveTab],
  );

  const setSearch = useCallback(
    (search: string) => {
      log("search -> %s", search);
      if (activeTabId) setTabSearch(activeTabId, search);
    },
    [activeTabId, setTabSearch],
  );

  const openInNewTab = useCallback(
    (target: string, options?: OpenNewTabOptions) => {
      if (!target) return;
      log("open in new tab -> %s", target);
      const nextTab = createSessionTab(target, { sort: sortState });
      if (options?.revealPath) queueTabReveal(nextTab.id, target, options.revealPath);
      emptyTabIdsRef.current.delete(nextTab.id);
      setTabs((prev) => {
        const index = activeTabId ? prev.findIndex((tab) => tab.id === activeTabId) : -1;
        const insertIndex = index >= 0 ? index + 1 : prev.length;
        // Insert to the right of the current tab so middle-click feels predictable.
        const next = [...prev];
        next.splice(insertIndex, 0, nextTab);
        return next;
      });
      // Selecting the tab later uses the regular navigation path.
      if (options?.background) return;
      setActiveTabId(nextTab.id);
      performNavigation(target, { sort: nextTab.sort, search: nextTab.search }, "navigate", nextTab.id, {
        revealPath: options?.revealPath,
      });
    },
    [activeTabId, emptyTabIdsRef, performNavigation, setActiveTabId, setTabs, sortState],
  );

  const openInBackgroundTab = useCallback(
    (path: string) => openInNewTab(path, { background: true }),
    [openInNewTab],
  );

  useLayoutEffect(() => {
    if (!galleryReveal) return;
    clearGalleryReveal(galleryReveal);
    const session = useStore.getState();
    const candidate = session.tabs.find(tab => tab.id === galleryReveal.tabId);
    const tab = candidate && (galleryReveal.hostId
      ? candidate.kind === "remote" && candidate.remote.hostId === galleryReveal.hostId && candidate.remote.path === galleryReveal.tabPath
      : candidate.kind === "folder" && folderPathKey(candidate.path) === folderPathKey(galleryReveal.tabPath ?? ""))
      ? candidate : undefined;

    if (session.activeTabId && session.activeTabId !== tab?.id) {
      const root = document.querySelector<HTMLElement>(`[data-file-pane="${pane}"]`);
      const viewport = root?.querySelector<HTMLElement>(".list-body, .thumb-viewport");
      if (viewport) session.setTabScrollTop(session.activeTabId, viewport.scrollTop);
    }

    if (galleryReveal.hostId) {
      const tabId = tab?.kind === "remote" ? tab.id : openRemoteTab(galleryReveal.hostId, galleryReveal.folder, pane);
      const tabPath = tab?.kind === "remote" ? tab.remote.path : galleryReveal.folder;
      queueRemoteGalleryReveal({ tabId, hostId: galleryReveal.hostId, tabPath, path: galleryReveal.path });
      const current = useStore.getState();
      current.setTabs(tabs => tabs.map(item => item.id === tabId && item.kind === "remote"
        ? { ...item, mapVisit: undefined, search: galleryReveal.keepSearch && item.search === galleryReveal.expectedSearch ? item.search : "",
          refreshVersion: (item.refreshVersion ?? 0) + 1 } : item));
      current.setActiveTabId(tabId);
    } else if (tab?.kind === "folder") {
      const search = galleryReveal.keepSearch && tab.search === galleryReveal.expectedSearch ? tab.search : "";
      if (tab.mapVisit) setMapVisit(tab.id);
      session.setTabSearch(tab.id, search);
      session.setActiveTabId(tab.id);
      performNavigation(tab.path, { sort: tab.sort, search }, "switch", tab.id,
        { revealPath: [galleryReveal.path] });
    } else {
      openInNewTab(galleryReveal.folder, { revealPath: [galleryReveal.path] });
    }
    requestAnimationFrame(() => {
      setBottomPaneActive(pane === "bottom");
      document.querySelector<HTMLElement>(`[data-file-pane="${pane}"]`)?.focus({ preventScroll: true });
    });
  }, [galleryReveal, openInNewTab, pane, performNavigation, setMapVisit, useStore]);

  const getActiveHistoryPaths = useCallback((direction: TabHistoryDirection) => (
    activeTab?.kind === "remote" ? activeTab.remoteHistory?.[direction].map(visitPath).reverse() ?? []
      : activeTab?.kind === "device" ? activeTab.deviceHistory?.[direction].map(visitPath).reverse() ?? [] : activeTabId ? getHistoryPaths(activeTabId, direction) : []
  ), [activeTab, activeTabId, getHistoryPaths]);

  const navigateHistory = useCallback((
    direction: TabHistoryDirection,
    offset = 0,
    expectedPath?: string,
  ) => {
    // An open menu belongs to the tab that supplied its history entries.
    if (!activeTabId || useStore.getState().activeTabId !== activeTabId) return;
    const store = useStore.getState();
    if (store.tabs.find(tab => tab.id === activeTabId)?.kind === "remote") {
      store.setTabs(tabs => tabs.map(tab => tab.id === activeTabId && tab.kind === "remote"
        ? applyRemoteChange(tab, current => navigateRemoteTab(current, direction, offset, expectedPath)) : tab));
      return;
    }
    if (store.tabs.find(tab => tab.id === activeTabId)?.kind === "device") {
      updateDeviceTab(pane, activeTabId, current => navigateDeviceTab(current, direction, offset, expectedPath));
      return;
    }
    const next = jumpHistory(activeTabId, direction, mapAt(activeTabId, pathForHistory) ?? pathForHistory, offset, expectedPath);
    if (next) {
      setMapVisit(activeTabId, typeof next === "object" ? next : undefined);
      performNavigation(visitPath(next), undefined, "navigate", activeTabId);
    }
  }, [activeTabId, jumpHistory, mapAt, pane, pathForHistory, performNavigation, setMapVisit, useStore]);

  const goBack = useCallback(() => navigateHistory("back"), [navigateHistory]);
  const goForward = useCallback(() => navigateHistory("forward"), [navigateHistory]);

  // Tab switches reuse the navigation path so the loader supersedes stale listings.
  const switchToTab = useCallback<SwitchToTab>(
    (path, options, tabId, details) => performNavigation(path, options, "switch", tabId, details),
    [performNavigation],
  );
  const lifecycle = useTabLifecycle({
    useStore, pane, tabs, currentPath, loadingPath, clearDir, setTabs, setActiveTabId,
    emptyTabIdsRef, pendingNavigationRef, takeHistory, restoreHistory, switchToTab,
  });

  return {
    tabs,
    activeTabId,
    recentJumps: visibleRecentJumps,
    activeTab,
    restoringTabs,
    displayPath,
    displaySearch,
    navigationRevealPath,
    viewMode,
    sortState,
    searchValue,
    canGoBack,
    canGoForward,
    getActiveHistoryPaths,
    navigateHistory,
    jumpTo,
    browseTo,
    setViewMode,
    setSort,
    setSearch,
    goBack,
    goForward,
    newTab,
    newPowerShellTab,
    openInNewTab,
    openInBackgroundTab,
    ...lifecycle,
    setTabScrollTop,
    removeRecentJump,
  };
};
