// Tab lifecycle for one pane: selecting, closing, moving between panes,
// reopening closed tabs, reordering and ending a terminal split.
// Navigation itself stays in useTabSession and is passed in as `performNavigation`.
import { useCallback } from "react";
import type { ListDirOptions, Tab } from "@/types";
import type { NavigationReveal, TabTransfer } from "@/types/tabs";
import { folderPathKey, makeDebug } from "@/lib";
import { firstUnanchoredTabIndex, reorderTabs as reorderTabList } from "@/lib/tabAnchors";
import type { useSessionStore } from "@/modules";
import { createSessionTab, createTerminalSessionTab, folderWithoutTerminal } from "@/modules/sessionStore";
import { closeLinkedTab } from "@/modules/paneLinkNavigation";
import type { useTabHistory } from "./tabHistory";
import type { useTabPersistence } from "./useTabPersistence";
import { clearTabReveal, getTabReveal, transferTabReveal } from "./pendingTabReveal";

const log = makeDebug("tabs");
const CLOSED_TAB_LIMIT = 20;

type SessionState = ReturnType<typeof useSessionStore.getState>;
type TabHistory = ReturnType<typeof useTabHistory>;
type TabPersistence = ReturnType<typeof useTabPersistence>;

// Switches the pane to a stored tab's folder through the regular navigation path.
export type SwitchToTab = (
  path: string,
  options: ListDirOptions,
  tabId: string,
  details?: { revealPath?: NavigationReveal; resetFilter?: boolean },
) => void;

type TabLifecycleOptions = {
  useStore: typeof useSessionStore;
  pane: "main" | "bottom";
  tabs: Tab[];
  currentPath: string;
  loadingPath: string | null;
  clearDir: (options?: { silent?: boolean }) => void;
  setTabs: SessionState["setTabs"];
  setActiveTabId: SessionState["setActiveTabId"];
  emptyTabIdsRef: TabPersistence["emptyTabIdsRef"];
  pendingNavigationRef: TabPersistence["pendingNavigationRef"];
  takeHistory: TabHistory["takeHistory"];
  restoreHistory: TabHistory["restoreHistory"];
  switchToTab: SwitchToTab;
};

export const useTabLifecycle = ({
  useStore,
  pane,
  tabs,
  currentPath,
  loadingPath,
  clearDir,
  setTabs,
  setActiveTabId,
  emptyTabIdsRef,
  pendingNavigationRef,
  takeHistory,
  restoreHistory,
  switchToTab,
}: TabLifecycleOptions) => {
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
      switchToTab(selected.path, { sort: selected.sort, search: selected.search }, id, {
        revealPath: getTabReveal(id, selected.path),
      });
    },
    [clearDir, emptyTabIdsRef, pendingNavigationRef, setActiveTabId, setTabs, switchToTab, tabs],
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
        switchToTab(fallback.path, { sort: fallback.sort, search: fallback.search }, fallback.id, {
          revealPath: getTabReveal(fallback.id, fallback.path),
        });
      }
    },
    [clearDir, currentPath, emptyTabIdsRef, loadingPath, pane, pendingNavigationRef, switchToTab,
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
      switchToTab(path, { sort, search }, tab.id, { revealPath, resetFilter });
      return;
    }
    if (!tab.path.trim()) {
      emptyTabIdsRef.current.add(tab.id);
      pendingNavigationRef.current = null;
      clearDir({ silent: true });
    } else {
      switchToTab(tab.path, { sort: tab.sort, search: tab.search }, tab.id, {
        revealPath: getTabReveal(tab.id, tab.path),
      });
    }
  }, [clearDir, emptyTabIdsRef, pendingNavigationRef, switchToTab]);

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
    selectTab,
    closeTab,
    closeAnchoredTab,
    moveTab,
    receiveTab,
    endTerminalSplit,
    reopenClosedTab,
    reorderTabs,
  };
};
