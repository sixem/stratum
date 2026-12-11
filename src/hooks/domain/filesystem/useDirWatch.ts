// Background directory change detection with silent refresh + tab dirty
// tracking. Native watcher payloads are normalized before they enter the
// debounce queue so the refresh path only deals with one change shape.
// Small batches patch the changed rows in place; large or unclear batches
// list the folder again, no more often than the listing's own cost allows.
// Written files are rechecked by useWrittenFileChecks, and a tab that becomes
// active is checked by useTabSwitchRefresh.
import { useCallback, useEffect, useRef } from "react";
import { folderPathKey, makeDebug } from "@/lib";
import { bumpDirectoryChildVersions } from "@/modules";
import type { FileEntry, SortState, Tab } from "@/types";
import type { LoadDirOptions, MetaRequestOptions } from "./fileManager.types";
import {
  consumePendingChanges,
  consumeQueuedRefreshWhenIdle,
  createWatchRefreshSchedulerState,
  evaluateActiveRefresh,
  finishRefreshRun,
  markActiveTabSynced,
  pruneSchedulerTabs,
  refreshCooldownFor,
  shouldRefreshOnTabSwitch,
} from "./watchRefreshScheduler";
import { WATCH_PATCH_PATH_LIMIT } from "@/lib/directoryDelta";
import {
  normalizeDirChangedEvent,
  normalizeDirRenameEvent,
  subscribeToWatchEvent,
  type QueuedWatchChange,
} from "./watchEventSubscriptions";
import { markDirectoryWatchFailed, noteDirectoryWatchChange, setDirectoryWatchListener, useDirectoryWatchRecovery } from "./useDirectoryWatchRecovery";
import { useTabSwitchRefresh } from "./useTabSwitchRefresh";
import { useWrittenFileChecks } from "./useWrittenFileChecks";

type UseDirWatchOptions = {
  pane?: "main" | "bottom";
  sharesWatch?: boolean;
  enabled: boolean;
  activeTabId: string | null;
  activeTabPath: string;
  currentPath: string;
  tabs: Tab[];
  sortState: SortState;
  entryByPath: ReadonlyMap<string, FileEntry>;
  searchQuery: string;
  loadDir: (path: string, options?: LoadDirOptions) => Promise<void>;
  // Optional metadata refresh for changed entries to keep thumbnails accurate.
  requestEntryMeta?: (paths: string[], options?: MetaRequestOptions) => Promise<unknown>;
  loading: boolean;
  onPresenceToggle?: (suppress: boolean) => void;
};

const DIR_CHANGE_DEBOUNCE_MS = 260;
const TAB_SWITCH_REFRESH_COOLDOWN_MS = 2000;

type PendingFolderChange = {
  path: string;
  // Entries that were created, removed, renamed or otherwise changed.
  entryPaths: Set<string>;
  // Entries that were only written to.
  writtenPaths: Set<string>;
  rename: boolean;
  rescan: boolean;
  // Too many entries changed to name them all.
  overflow: boolean;
};

// Only file sizes or dates changed, so metadata checks can replace a listing.
const isWritesOnly = (change: PendingFolderChange) =>
  change.entryPaths.size === 0 && change.writtenPaths.size > 0 &&
  !change.rename && !change.rescan && !change.overflow;

const log = makeDebug("watch");

export const useDirWatch = (options: UseDirWatchOptions) => {
  const { pane = "main", sharesWatch = false, enabled, activeTabId, activeTabPath, currentPath, tabs, loading } = options;
  // Timers and watcher callbacks read the latest options through this ref.
  const latestRef = useRef(options);
  useEffect(() => {
    latestRef.current = options;
  });
  const schedulerRef = useRef(createWatchRefreshSchedulerState());
  const pendingChangesRef = useRef(new Map<string, PendingFolderChange>());
  const recoveryPathRef = useRef("");
  const refreshActiveRef = useRef<(reason: string) => void>(() => {});
  const externalSuppressedRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const refreshTimerRef = useRef<number | null>(null);
  // How long the last full refresh of the active folder took.
  const lastListingMsRef = useRef(0);

  const setExternalSuppressed = useCallback((next: boolean) => {
    if (externalSuppressedRef.current === next) return;
    externalSuppressedRef.current = next;
    latestRef.current.onPresenceToggle?.(next);
  }, []);

  const clearDeferredRefresh = useCallback(() => {
    if (refreshTimerRef.current != null) window.clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = null;
  }, []);

  const refreshActive = useCallback((reason: string) => {
    const latest = latestRef.current;
    const decision = evaluateActiveRefresh(schedulerRef.current, {
      enabled: latest.enabled,
      activeTabId: latest.activeTabId,
      activeTabPath: latest.activeTabPath,
      currentPath: latest.currentPath,
      loading: latest.loading,
      now: Date.now(),
      refreshCooldownMs: refreshCooldownFor(lastListingMsRef.current),
    });
    if (decision.kind === "defer") {
      if (refreshTimerRef.current != null) return;
      const tab = latest.activeTabId;
      const path = folderPathKey(latest.activeTabPath);
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        const now = latestRef.current;
        if (tab === now.activeTabId && path === folderPathKey(now.activeTabPath)) {
          refreshActiveRef.current("coalesced");
        }
      }, decision.delayMs);
      return;
    }
    if (decision.kind !== "start") return;
    clearDeferredRefresh();
    const recovery = recoveryPathRef.current === folderPathKey(decision.viewPath);
    if (recovery) recoveryPathRef.current = "";
    if (decision.suppressPresence) {
      setExternalSuppressed(true);
    }

    const options: LoadDirOptions = {
      sort: latest.sortState,
      search: latest.searchQuery,
      force: true,
      silent: true,
      includeMeta: recovery || undefined,
      suppressError: recovery || undefined,
      // Avoid fast + full double refreshes when sorting by size/modified.
      // A single full refresh keeps ordering stable and prevents flicker.
      fast: latest.sortState.key === "name",
    };
    log("refresh(%s): %s", reason, decision.viewPath);
    const startedAt = performance.now();
    void latest.loadDir(decision.viewPath, options).finally(() => {
      lastListingMsRef.current = performance.now() - startedAt;
      const runQueued = finishRefreshRun(schedulerRef.current);
      if (decision.suppressPresence) {
        setExternalSuppressed(false);
      }
      if (runQueued) {
        refreshActiveRef.current("queued");
      }
    });
  }, [clearDeferredRefresh, setExternalSuppressed]);

  useEffect(() => {
    refreshActiveRef.current = refreshActive;
  }, [refreshActive]);

  const refreshForWriteLayout = useCallback(() => refreshActiveRef.current("fs-write-layout"), []);
  const {
    check: checkWrittenFiles, schedule: scheduleWriteChecks, clear: clearWriteChecks, pendingKey: pendingWriteCheckKey,
  } = useWrittenFileChecks(latestRef, refreshForWriteLayout);

  // Re-reads only the changed rows of the active folder. The loader falls back
  // to a full listing when the displayed listing cannot absorb them.
  const patchActive = useCallback((paths: string[]) => {
    const latest = latestRef.current;
    const scheduler = schedulerRef.current;
    // A rename should not play the new-entry animation, as with a refresh.
    const suppressPresence = scheduler.suppressNextRefresh;
    scheduler.suppressNextRefresh = false;
    if (suppressPresence) setExternalSuppressed(true);
    const viewPath = latest.activeTabPath;
    log("patch: %s (%d paths)", viewPath, paths.length);
    void latest.loadDir(viewPath, {
      sort: latest.sortState,
      search: latest.searchQuery,
      force: true,
      silent: true,
      fast: latest.sortState.key === "name",
      changedPaths: paths,
    }).finally(() => {
      if (suppressPresence) setExternalSuppressed(false);
    });
  }, [setExternalSuppressed]);

  const recoverVisibleFolder = useCallback((path: string) => {
    const key = folderPathKey(path);
    if (!key || key !== folderPathKey(latestRef.current.activeTabPath)) return;
    recoveryPathRef.current = key;
    refreshActiveRef.current("watch-recovery");
  }, []);

  const flushPendingChanges = useCallback(() => {
    const pending = pendingChangesRef.current;
    if (pending.size === 0) return;
    const latest = latestRef.current;
    if (!latest.enabled) {
      pending.clear();
      return;
    }
    const activeKey = folderPathKey(latest.activeTabPath);
    const currentKey = folderPathKey(latest.currentPath);
    const activeChange = pending.get(activeKey);
    const currentChange = pending.get(currentKey);
    const metaPaths = currentChange
      ? [...new Set([...currentChange.entryPaths, ...currentChange.writtenPaths])] : [];
    const changes = [...pending.values()];
    pending.clear();
    const paths = changes.map(({ path }) => path);
    // The main subscriber observes events from both native watches. Publish each
    // shared folder revision once, while both panes update their own tab state.
    if (pane === "main") bumpDirectoryChildVersions(paths);
    const changeResult = consumePendingChanges(schedulerRef.current, {
      pendingPaths: paths,
      renamePaths: changes.filter(({ rename }) => rename).map(({ path }) => path),
      activeTabId: latest.activeTabId,
      activeTabPath: latest.activeTabPath,
      tabs: latest.tabs,
    });

    const writtenPaths = changeResult.shouldRefreshActive && activeKey === currentKey && latest.requestEntryMeta
      ? currentChange?.writtenPaths : undefined;
    const knownWrites: string[] = [];
    const otherPaths: string[] = [];
    for (const path of metaPaths) {
      if (writtenPaths?.has(path) && !currentChange?.entryPaths.has(path) &&
        latest.entryByPath.get(path)?.isDir === false) knownWrites.push(path);
      else otherPaths.push(path);
    }
    // A patch reads fresh rows itself, so its paths need no separate stats.
    let patchedPaths: ReadonlySet<string> | null = null;
    if (changeResult.shouldRefreshActive) {
      if (activeChange?.rescan) {
        recoverVisibleFolder(latest.activeTabPath);
      } else if (activeChange && isWritesOnly(activeChange) && !latest.loading &&
        knownWrites.length > 0 && otherPaths.length === 0) {
        // Only sizes or dates changed; the write checks below cover it.
      } else if (activeChange && !activeChange.overflow && activeKey === currentKey &&
        activeChange.entryPaths.size > 0 && activeChange.entryPaths.size <= WATCH_PATCH_PATH_LIMIT &&
        !latest.searchQuery.trim() && !latest.loading && !schedulerRef.current.refreshInFlight) {
        patchedPaths = activeChange.entryPaths;
        patchActive([...activeChange.entryPaths]);
      } else {
        refreshActiveRef.current("fs-event");
      }
    }

    // A listing can run while a different file is still being written.
    // Keep the write checks even if this batch also contains a namespace change.
    if (knownWrites.length > 0) {
      checkWrittenFiles(currentKey, knownWrites);
      scheduleWriteChecks(currentKey, knownWrites);
    }
    const statPaths = patchedPaths ? otherPaths.filter((path) => !patchedPaths.has(path)) : otherPaths;
    if (statPaths.length > 0) {
      // Retain changed entries while the listing refresh and bounded stats settle.
      void latest.requestEntryMeta?.(statPaths, { force: true }).catch(() => {});
    }
  }, [checkWrittenFiles, pane, patchActive, recoverVisibleFolder, scheduleWriteChecks]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current != null) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      flushPendingChanges();
    }, DIR_CHANGE_DEBOUNCE_MS);
  }, [flushPendingChanges]);

  const queueWatchChange = useCallback(
    (change: QueuedWatchChange) => {
      const key = folderPathKey(change.watchedPath);
      noteDirectoryWatchChange(change.watchedPath);
      if (change.watchFailed) markDirectoryWatchFailed(pane, change.watchedPath);
      const pending = pendingChangesRef.current;
      const folder = pending.get(key) ?? {
        path: change.watchedPath, entryPaths: new Set<string>(), writtenPaths: new Set<string>(),
        rename: false, rescan: false, overflow: false,
      };
      folder.rename ||= change.rename === true;
      folder.rescan ||= Boolean(change.rescan || change.watchFailed);
      folder.overflow ||= change.overflow === true;
      for (const path of change.entryPaths) folder.entryPaths.add(path);
      for (const path of change.writtenPaths) folder.writtenPaths.add(path);
      pending.set(key, folder);
      scheduleFlush();
    },
    [pane, scheduleFlush],
  );

  // Both native events feed the same queue. Each reports whether its listener is live.
  useEffect(() => {
    if (!enabled) return;
    const listener = (kind: "changed" | "renamed", label: string) => ({
      onChange: queueWatchChange,
      onReady: () => setDirectoryWatchListener(pane, kind, true),
      onError: (error: unknown) => {
        setDirectoryWatchListener(pane, kind, false);
        log("%s listen failed: %o", label, error);
      },
    });
    const stops = [
      subscribeToWatchEvent({
        eventName: "dir_changed", normalizePayload: normalizeDirChangedEvent, ...listener("changed", "change"),
      }),
      subscribeToWatchEvent({
        eventName: "dir_rename", normalizePayload: normalizeDirRenameEvent, ...listener("renamed", "rename"),
      }),
    ];
    return () => {
      setDirectoryWatchListener(pane, "changed", false);
      setDirectoryWatchListener(pane, "renamed", false);
      for (const stop of stops) stop();
    };
  }, [enabled, pane, queueWatchChange]);

  useDirectoryWatchRecovery({ enabled, pane, sharesWatch, path: activeTabPath, refreshFolder: recoverVisibleFolder });

  useEffect(() => {
    if (recoveryPathRef.current !== folderPathKey(activeTabPath)) recoveryPathRef.current = "";
    lastListingMsRef.current = 0;
    clearDeferredRefresh();
    if (!enabled || pendingWriteCheckKey() !== folderPathKey(activeTabPath)) clearWriteChecks();
  }, [activeTabId, activeTabPath, clearDeferredRefresh, clearWriteChecks, enabled, pendingWriteCheckKey]);

  useEffect(() => {
    // Drop stale IDs when tabs close so dirty/refresh maps stay bounded.
    pruneSchedulerTabs(schedulerRef.current, tabs);
  }, [tabs]);

  const refreshSwitchedTab = useCallback((tabId: string) => {
    if (shouldRefreshOnTabSwitch(schedulerRef.current, tabId, Date.now(), TAB_SWITCH_REFRESH_COOLDOWN_MS)) {
      refreshActiveRef.current("tab-switch");
    }
  }, []);
  useTabSwitchRefresh(enabled, activeTabId, refreshSwitchedTab);

  useEffect(() => {
    if (consumeQueuedRefreshWhenIdle(schedulerRef.current, enabled, loading)) {
      refreshActiveRef.current("queued");
    }
  }, [enabled, loading]);

  useEffect(() => {
    markActiveTabSynced(
      schedulerRef.current,
      activeTabId,
      activeTabPath,
      currentPath,
      Date.now(),
    );
  }, [activeTabId, activeTabPath, currentPath]);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current != null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      clearDeferredRefresh();
    };
  }, [clearDeferredRefresh]);
};
