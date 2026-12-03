// Owns the displayed directory snapshot and the request allowed to replace it.
import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import { listDirWithParent, statDirChildren } from "@/api";
import { describeFolderError, folderPathKey, toMessage } from "@/lib";
import { applyDirectoryDelta, WATCH_PATCH_PATH_LIMIT } from "@/lib/directoryDelta";
import { DIR_CACHE_ENTRY_LIMIT, DIR_CACHE_LIMIT } from "@/constants";
import { useSettingsStore } from "@/modules/settings.store";
import type { FileEntry, ListDirOptions } from "@/types";
import { resolveQuery } from "./fileManager.query";
import type { DirCacheEntry, FileManagerDebug, LoadDirOptions } from "./fileManager.types";
import { DirectoryCache } from "./directoryCache";
import { directoryWatchToken } from "./useDirectoryWatchRecovery";
import { buildQueryKey, DirectoryRequests } from "./directoryRequests";
import type { DirectoryRequest } from "./directoryRequests";

type UseDirectoryLoaderOptions = {
  pane?: "main" | "bottom";
  loadIdRef: MutableRefObject<number>;
  primeEntryMeta: (items: FileEntry[], folder: string, cached?: boolean) => void;
  setMetaListingPending: (pending: boolean) => void;
  reportError: (title: string, message: string) => void;
  getRestoreRevision: () => number;
  log: FileManagerDebug;
  perf: FileManagerDebug;
};

// Keep native request generations monotonic across closing and reopening a pane.
const lastGeneration = { main: 0, bottom: 0 };

export const useDirectoryLoader = ({
  pane = "main",
  loadIdRef,
  primeEntryMeta,
  setMetaListingPending,
  reportError,
  getRestoreRevision,
  log,
  perf,
}: UseDirectoryLoaderOptions) => {
  const [currentPath, setCurrentPath] = useState("");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [displayedQueryKey, setDisplayedQueryKey] = useState<string | null>(null);
  const [cachedListing, setCachedListing] = useState(false);
  const [totalCount, setTotalCount] = useState(0);
  const [unsupportedNameCount, setUnsupportedNameCount] = useState(0);
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const currentPathRef = useRef("");
  const nameSnapshotRef = useRef<{ path: string; direction: string; generation: number; watch: string } | null>(null);
  // The listing on screen, which watch patches build on.
  const shownSnapshotRef = useRef<DirCacheEntry | null>(null);
  // Watch patches run one at a time so an older stat never lands after a newer one.
  const patchQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const [requests] = useState(() => new DirectoryRequests());
  const [cache] = useState(() => new DirectoryCache(DIR_CACHE_LIMIT, DIR_CACHE_ENTRY_LIMIT));
  // Hidden items are filtered natively, so every listing and watch patch carries this choice.
  const showHidden = useSettingsStore(state => state.showHiddenItems);
  const showHiddenRef = useRef(showHidden);
  showHiddenRef.current = showHidden;

  const peekDirCache = useCallback((target: string, options?: ListDirOptions) => {
    if (!target) return null;
    const query = resolveQuery(options, requests.displayed?.query);
    return cache.get(buildQueryKey(target, query)) ?? null;
  }, [cache, requests]);

  const showSnapshot = useCallback((request: DirectoryRequest, snapshot: DirCacheEntry, cached = false) => {
    currentPathRef.current = request.path;
    shownSnapshotRef.current = snapshot;
    primeEntryMeta(snapshot.entries, request.path, cached);
    setEntries(snapshot.entries);
    setDisplayedQueryKey(request.key);
    setCachedListing(cached);
    setTotalCount(snapshot.totalCount);
    setUnsupportedNameCount(snapshot.unsupportedNameCount);
    setCurrentPath(request.path);
    setParentPath(snapshot.parentPath);
  }, [primeEntryMeta]);

  // Updates only the watched rows of the confirmed listing on screen. Returns
  // false when the change needs a full listing instead: another listing is
  // pending, a search filter is active, the batch is large, or a changed entry
  // has a name the listing hides.
  const patchDisplayed = useCallback(async (target: string, options: LoadDirOptions) => {
    const changed = options.changedPaths;
    const displayed = requests.displayed;
    if (!changed?.length || changed.length > WATCH_PATCH_PATH_LIMIT || requests.pending || !displayed ||
      !shownSnapshotRef.current || folderPathKey(displayed.path) !== folderPathKey(target)) return false;
    const query = resolveQuery(options, displayed.query);
    if (query.search.trim() || buildQueryKey(target, query) !== displayed.key) return false;
    const restoreRevision = getRestoreRevision();
    const loadId = loadIdRef.current;
    let fresh;
    try {
      fresh = await statDirChildren(displayed.path, changed, showHiddenRef.current);
    } catch (error) {
      log("patch failed: %s (%o)", target, error);
      return false;
    }
    // A listing that started meanwhile already reflects these changes.
    if (restoreRevision !== getRestoreRevision() || loadIdRef.current !== loadId ||
      requests.displayed !== displayed || requests.pending) return true;
    if (fresh.unsupported) return false;
    const shown = shownSnapshotRef.current;
    if (!shown) return true;
    const delta = applyDirectoryDelta(shown.entries, changed, fresh.entries, query.sort);
    const next: DirCacheEntry = {
      ...shown, entries: delta.entries, totalCount: Math.max(0, shown.totalCount + delta.countChange),
    };
    // The native name snapshot no longer matches the folder.
    nameSnapshotRef.current = null;
    cache.remember(displayed.key, next);
    showSnapshot(displayed, next);
    log("patched %s: %d changed", target, changed.length);
    return true;
  }, [cache, getRestoreRevision, loadIdRef, log, requests, showSnapshot]);

  const loadDir = useCallback(
    async (target: string, options?: LoadDirOptions) => {
      if (!target) return;
      if (options?.changedPaths) {
        const patch = patchQueueRef.current.then(() => patchDisplayed(target, options));
        patchQueueRef.current = patch.catch(() => {});
        if (await patch) return;
      }
      const query = resolveQuery(options, requests.pending?.query ?? requests.displayed?.query);
      const canUseNameSnapshot = query.sort.key === "name" && options?.fast !== false && !options?.includeMeta;
      const watch = directoryWatchToken(pane, target);
      const snapshot = nameSnapshotRef.current;
      const sameSnapshot = snapshot && watch && snapshot.watch === watch
        && folderPathKey(snapshot.path) === folderPathKey(target) && snapshot.direction === query.sort.dir;
      if (options?.force || !canUseNameSnapshot || !sameSnapshot) nameSnapshotRef.current = null;
      const snapshotGeneration = options?.reuseNameSnapshot && !options?.force && canUseNameSnapshot && sameSnapshot
        ? snapshot.generation : undefined;
      const captureNameSnapshot = Boolean(watch && canUseNameSnapshot);
      const key = buildQueryKey(target, query);
      const linked = options?.linked;
      // Keep the counterpart's current listing until the linked folder opens.
      const cached = options?.force || linked ? null : cache.get(key);
      const request = requests.start(target, key, query, Boolean(cached), options);
      if (!request) return;
      setMetaListingPending(true);
      const restoreRevision = getRestoreRevision();
      if (!linked) loadIdRef.current += 1;
      const generation = Math.max(Date.now(), lastGeneration[pane] + 1);
      lastGeneration[pane] = generation;
      setFailedPath(null);
      setLoadingPath(request.foreground && !linked ? target : null);
      if (cached) {
        cache.remember(key, cached);
        requests.commit(request);
        showSnapshot(request, cached, true);
      }

      log("loadDir start: %s", target);
      const start = perf.enabled ? performance.now() : 0;
      try {
        // The native listing already returns folders first in the requested order.
        let result = await listDirWithParent(target, {
          ...query,
          fast: options?.fast ?? query.sort.key === "name",
          includeMeta: options?.includeMeta,
          generation,
          pane,
          snapshotGeneration,
          captureNameSnapshot,
          showHidden: showHiddenRef.current,
        });
        if (snapshotGeneration !== undefined && directoryWatchToken(pane, target) !== watch) {
          if (restoreRevision !== getRestoreRevision() || requests.pending !== request) return;
          nameSnapshotRef.current = null;
          const nextGeneration = Math.max(Date.now(), lastGeneration[pane] + 1);
          lastGeneration[pane] = nextGeneration;
          result = await listDirWithParent(target, {
            ...query, fast: options?.fast ?? query.sort.key === "name", includeMeta: options?.includeMeta,
            generation: nextGeneration, pane, showHidden: showHiddenRef.current,
          });
        }
        if (restoreRevision !== getRestoreRevision() || (linked && !linked.isCurrent()) || !requests.commit(request)) return;
        if (linked) {
          loadIdRef.current += 1;
          linked.onCommit();
        }
        if (perf.enabled) {
          perf(
            "list_dir_with_parent: %s (%d of %d entries) in %dms",
            target, result.entries.length, result.totalCount, Math.round(performance.now() - start),
          );
        }
        showSnapshot(request, result);
        cache.remember(key, result);
        if (captureNameSnapshot && snapshotGeneration === undefined && directoryWatchToken(pane, target) === watch) {
          nameSnapshotRef.current = { path: target, direction: query.sort.dir, generation, watch: watch! };
        }
        log("loadDir done: %s (%d entries)", target, result.entries.length);
      } catch (error) {
        if (restoreRevision !== getRestoreRevision() || requests.pending !== request) return;
        if (linked) {
          linked.onUnavailable();
          return;
        }
        setFailedPath(target);
        log("loadDir error: %s (%o)", target, error);
        if (!options?.suppressError) {
          reportError("Couldn't open folder", `${describeFolderError(toMessage(error, "unknown error"))}

${target}`);
        }
      } finally {
        if (requests.finish(request)) {
          setMetaListingPending(false);
          setLoadingPath(null);
        }
      }
    },
    [cache, pane, loadIdRef, log, patchDisplayed, perf, reportError, getRestoreRevision, requests, setMetaListingPending, showSnapshot],
  );

  const refresh = useCallback(async () => {
    const target = requests.pending ?? requests.displayed;
    if (target) await loadDir(target.path, { ...target.query, force: true });
  }, [loadDir, requests]);

  // Cached listings were read with the old choice; drop them and read the open folder again.
  const appliedShowHidden = useRef(showHidden);
  useEffect(() => {
    if (appliedShowHidden.current === showHidden) return;
    appliedShowHidden.current = showHidden;
    cache.clear();
    nameSnapshotRef.current = null;
    void refresh();
  }, [cache, refresh, showHidden]);

  const refreshAfterChange = useCallback(async () => {
    const displayed = requests.displayed;
    if (!displayed) return;
    const query = requests.pending?.query ?? displayed.query;
    await loadDir(displayed.path, { ...query, force: true, silent: true });
  }, [loadDir, requests]);

  const clearDir = useCallback((_options?: { silent?: boolean }) => {
    requests.clear();
    nameSnapshotRef.current = null;
    shownSnapshotRef.current = null;
    loadIdRef.current += 1;
    currentPathRef.current = "";
    primeEntryMeta([], "");
    setMetaListingPending(false);
    setEntries([]);
    setDisplayedQueryKey(null);
    setTotalCount(0);
    setUnsupportedNameCount(0);
    setCurrentPath("");
    setParentPath(null);
    setLoadingPath(null);
    setFailedPath(null);
  }, [loadIdRef, primeEntryMeta, requests, setMetaListingPending]);

  return {
    confirmedQueryKey: cachedListing ? null : displayedQueryKey,
    currentPath, parentPath, entries, displayedQueryKey, totalCount, unsupportedNameCount, loadingPath, failedPath, currentPathRef,
    loadDir, clearDir, peekDirCache, refresh, refreshAfterChange,
  };
};
