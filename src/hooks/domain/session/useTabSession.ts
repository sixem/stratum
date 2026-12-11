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
import type { NavigationReveal, TabHistoryDirection, TabTransfer } from "@/types/tabs";
import { DEFAULT_TAB_STATE, makeDebug, folderPathKey, getNextTrailPath } from "@/lib";
import { firstUnanchoredTabIndex, reorderTabs as reorderTabList } from "@/lib/tabAnchors";
import { useSessionStore } from "@/modules";
import { createSessionTab, createTerminalSessionTab, folderWithoutTerminal, useBottomSessionStore } from "@/modules/sessionStore";
import { registerShellNavigation, rememberShellDirectory } from "@/modules/terminalSplit";
import { resolveDefaultViewMode, useSettingsStore } from "@/modules/settings.store";
import { beginLinkedNavigation, closeLinkedTab, registerPaneLinkReceiver } from "@/modules/paneLinkNavigation";
import type { LinkedNavigation } from "@/modules/paneLinkNavigation";
import type { LoadDirOptions } from "@/hooks/domain/filesystem/fileManager.types";
import { useTabHistory } from "./tabHistory";
import { visitPath } from "@/lib/tabHistoryStacks";
import type { FolderMapVisit } from "@/types/tabs";
import { removeRecentJump, usePendingJump, useRecentJumps } from "./tabNavigation";
import { useTabPersistence } from "./useTabPersistence";
import { clearTabReveal, getTabReveal, queueTabReveal, transferTabReveal } from "./pendingTabReveal";

type TabSessionOptions = {
  useStore?: typeof useSessionStore;
  currentPath: string;
  loadingPath: string | null;
  loadDir: (path: string, options?: LoadDirOptions) => Promise<void>;
  clearDir: (options?: { silent?: boolean }) => void;
  keepFilterOnNavigation: boolean;
};

const log = makeDebug("tabs");
const CLOSED_TAB_LIMIT = 20;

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
    [activeTabId, performNavigation, setActiveTabId, setTabs, sortState],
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

  const selectTab = useCallback(
    (id: string) => {
      const selected = tabs.find((tab) => tab.id === id);
      if (!selected) return;
      log("select tab -> %s (%s)", id, selected.path);
      const isEmptyTab =
        emptyTabIdsRef.current.has(selected.id) || !selected.path.trim();
      if (isEmptyTab) {
        if (!emptyTabIdsRef.current.has(selected.id)) {
          emptyTabIdsRef.current.add(selected.id);
        }
        pendingNavigationRef.current = null;
        if (selected.path.trim()) {
          setTabs((prev) => {
            const index = prev.findIndex((tab) => tab.id === selected.id);
            if (index === -1) return prev;
            const tab = prev[index];
            if (!tab.path.trim()) return prev;
            const next = [...prev];
            next[index] = { ...tab, path: "", crumbTrailPath: "" };
            return next;
          });
        }
        setActiveTabId(id);
        clearDir({ silent: true });
        return;
      }
      setActiveTabId(id);
      // Let the loader decide whether the *query* is already displayed. Even a
      // tab at the same path must supersede a pending load for another folder.
      performNavigation(selected.path, { sort: selected.sort, search: selected.search }, "switch", id, {
        revealPath: getTabReveal(id, selected.path),
      });
    },
    [clearDir, performNavigation, setActiveTabId, setTabs, tabs],
  );

  const removeTab = useCallback(
    (id: string, { scrollTop, receive, closeAnchored }: {
      scrollTop?: number;
      receive?: (transfer: TabTransfer) => boolean;
      closeAnchored?: boolean;
    }) => {
      // The UI may have just saved the outgoing scroll position.
      const session = useStore.getState();
      const index = session.tabs.findIndex((tab) => tab.id === id);
      if (index === -1) return;
      const tab = session.tabs[index];
      if (tab.anchored && !closeAnchored) return;
      const savedTab = scrollTop !== undefined && Number.isFinite(scrollTop)
        ? { ...tab, scrollTop: Math.max(0, Math.round(scrollTop)) }
        : tab;
      const history = takeHistory(id);
      const wasActive = id === session.activeTabId;
      const pending = pendingNavigationRef.current;
      const navigation = receive && wasActive && pending?.tabId === id &&
        folderPathKey(loadingPath ?? currentPath) === folderPathKey(pending.path)
        ? {
          path: pending.path, sort: pending.sort, search: pending.search,
          revealPath: pending.revealPath ?? undefined,
          resetFilter: pending.resetFilter?.previousSearch === tab.search,
        }
        : undefined;
      // A move only removes the original once the other pane owns the tab.
      if (receive && !receive({ tab: savedTab, history, navigation })) {
        if (history) restoreHistory(id, history);
        return;
      }
      if (!receive) clearTabReveal(id);
      closeLinkedTab(pane, id);
      log("%s tab -> %s", receive ? "move" : "close", id);
      emptyTabIdsRef.current.delete(id);
      const nextTabs = session.tabs.filter((tab) => tab.id !== id);
      const fallback = nextTabs[Math.max(0, index - 1)] ?? nextTabs[0];
      session.updateSession({
        tabs: nextTabs,
        activeTabId: wasActive || !fallback ? fallback?.id ?? null : session.activeTabId,
        ...(receive || tab.terminal ? {} : { closedTabs: [{ tab: folderWithoutTerminal(savedTab), history, index }, ...session.closedTabs].slice(0, CLOSED_TAB_LIMIT) }),
      });

      if (!fallback || (wasActive && !fallback.path.trim())) {
        pendingNavigationRef.current = null;
        clearDir({ silent: true });
        return;
      }

      if (wasActive) {
        performNavigation(fallback.path, { sort: fallback.sort, search: fallback.search }, "switch", fallback.id, {
          revealPath: getTabReveal(fallback.id, fallback.path),
        });
      }
    },
    [clearDir, currentPath, emptyTabIdsRef, loadingPath, pane, pendingNavigationRef, performNavigation,
      restoreHistory, takeHistory, useStore],
  );

  const closeTab = useCallback((id: string, scrollTop?: number) => removeTab(id, { scrollTop }), [removeTab]);
  // The tab context menu is the only close action that bypasses anchoring.
  const closeAnchoredTab = useCallback((id: string, scrollTop?: number) =>
    removeTab(id, { scrollTop, closeAnchored: true }), [removeTab]);
  const moveTab = useCallback((id: string, receive: (transfer: TabTransfer) => boolean, scrollTop?: number) =>
    removeTab(id, { scrollTop, receive }), [removeTab]);

  const activateStoredTab = useCallback((tab: Tab, navigation?: TabTransfer["navigation"]) => {
    if (navigation) {
      const { path, sort, search, revealPath, resetFilter } = navigation;
      performNavigation(path, { sort, search }, "switch", tab.id, { revealPath, resetFilter });
      return;
    }
    if (!tab.path.trim()) {
      emptyTabIdsRef.current.add(tab.id);
      pendingNavigationRef.current = null;
      clearDir({ silent: true });
    } else {
      performNavigation(tab.path, { sort: tab.sort, search: tab.search }, "switch", tab.id, {
        revealPath: getTabReveal(tab.id, tab.path),
      });
    }
  }, [clearDir, emptyTabIdsRef, pendingNavigationRef, performNavigation]);

  const receiveTab = useCallback(({ tab, history, navigation }: TabTransfer, toIndex: number) => {
    if (tab.anchored) return false;
    const session = useStore.getState();
    const idInUse = session.tabs.some(({ id }) => id === tab.id) ||
      session.closedTabs.some((closed) => closed.tab.id === tab.id);
    const incoming = idInUse ? { ...tab, id: createSessionTab(tab.path).id } : tab;
    if (idInUse) transferTabReveal(tab.id, incoming.id);
    const nextTabs = [...session.tabs];
    nextTabs.splice(Math.min(Math.max(toIndex, firstUnanchoredTabIndex(nextTabs)), nextTabs.length), 0, incoming);
    session.updateSession({ tabs: nextTabs, activeTabId: incoming.id });
    if (history) restoreHistory(incoming.id, history);
    activateStoredTab(incoming, navigation);
    return true;
  }, [activateStoredTab, restoreHistory, useStore]);

  const endTerminalSplit = (id: string, keep: "both" | "folder" | "terminal") => {
    const session = useStore.getState();
    const index = session.tabs.findIndex(tab => tab.id === id);
    const folder = session.tabs[index];
    if (!folder?.split || (folder.anchored && keep === "terminal")) return;
    const next = [...session.tabs];
    next[index] = folderWithoutTerminal(folder);
    const keepShellActive = keep === "terminal" && session.activeTabId === id;
    if (keep === "folder") {
      session.setTabs(next);
      return;
    }
    const shell = createTerminalSessionTab(folder.split.terminal);
    next.splice(Math.max(index + 1, firstUnanchoredTabIndex(next)), 0, shell);
    session.updateSession({ tabs: next, activeTabId: keepShellActive ? shell.id : session.activeTabId });
    if (keep === "terminal") {
      closeTab(id);
      if (keepShellActive) activateStoredTab(shell);
    }
  };

  // Reopens the most recently closed tab, or the one at `which` in the closed list.
  const reopenClosedTab = useCallback((which = 0) => {
    const session = useStore.getState();
    const closed = session.closedTabs[which];
    if (!closed) return false;
    const remainingClosedTabs = session.closedTabs.filter((_, position) => position !== which);

    const { index, history } = closed;
    // Closed tabs outlive restarts and workspace switches, so their id may be taken again.
    const tab = session.tabs.some(({ id }) => id === closed.tab.id)
      ? { ...closed.tab, id: createSessionTab(closed.tab.path).id }
      : closed.tab;
    const nextTabs = [...session.tabs];
    const boundary = firstUnanchoredTabIndex(nextTabs);
    const position = tab.anchored ? Math.min(index, boundary) : Math.max(index, boundary);
    nextTabs.splice(Math.min(position, nextTabs.length), 0, tab);
    session.updateSession({ tabs: nextTabs, activeTabId: tab.id, closedTabs: remainingClosedTabs });
    if (history) restoreHistory(tab.id, history);
    activateStoredTab(tab);
    return true;
  }, [activateStoredTab, restoreHistory, useStore]);

  const reorderTabs = useCallback(
    (fromId: string, toIndex: number) => {
      setTabs((prev) => reorderTabList(prev, fromId, toIndex));
    },
    [setTabs],
  );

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
    endTerminalSplit,
    openInNewTab,
    openInBackgroundTab,
    selectTab,
    closeTab,
    closeAnchoredTab,
    moveTab,
    receiveTab,
    reopenClosedTab,
    reorderTabs,
    setTabScrollTop,
    removeRecentJump,
  };
};
