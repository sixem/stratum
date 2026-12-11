// Tauri-backed indexed-search API calls.
import { invoke } from "@tauri-apps/api/core";
import { cancellableRequest } from "@/lib/cancellableRequest";
import type {
  IndexedDriveStatus,
  IndexedPathMatch,
  IndexedPathPage,
  IndexedPathPageQuery,
  IndexedPathQuery,
  IndexedSearchServiceStatus,
} from "@/types";

const fetchIndexedSearchSnapshot = async () =>
  Promise.allSettled([
    invoke<IndexedSearchServiceStatus>("get_indexed_search_status"),
    invoke<IndexedDriveStatus[]>("list_indexed_drive_statuses"),
  ]);

let pendingSnapshot: ReturnType<typeof fetchIndexedSearchSnapshot> | undefined;

// The shell and modal can both request status while a scan is running.
// Share any in-flight pair of calls between them.
export const getIndexedSearchSnapshot = () => {
  pendingSnapshot ??= fetchIndexedSearchSnapshot().finally(() => {
    pendingSnapshot = undefined;
  });
  return pendingSnapshot;
};

export const setIndexedSearchEnabled = (enabled: boolean, excludedDriveRoots: string[]) =>
  invoke<void>("set_indexed_search_enabled", { enabled, excludedDriveRoots });

export const listIndexableDriveRoots = () =>
  invoke<string[]>("list_indexable_drive_roots");

export const nudgeIndexedSearch = () => invoke<void>("nudge_indexed_search");

export const getIndexedSearchCatalogPath = () =>
  invoke<string>("get_indexed_search_catalog_path");

export const queryIndexedPaths = (query: IndexedPathQuery) =>
  invoke<IndexedPathMatch[]>("query_indexed_paths", { query });

const queryPage = <T>(command: string, query: object, signal?: AbortSignal) => {
  if (!signal) return invoke<T>(command, { query });
  return cancellableRequest(signal,
    () => invoke<string>("begin_indexed_query"),
    requestId => invoke<T>(command, { query, requestId }),
    requestId => invoke("cancel_indexed_query", { requestId }),
  );
};

export const queryIndexedPathPage = (query: IndexedPathPageQuery, signal?: AbortSignal) =>
  queryPage<IndexedPathPage>("query_indexed_path_page", query, signal);

export const queryIndexedFolderPage = (query: { search: string; scopeRoots: string[]; maxDepth: number | null; limit: number; cursor?: string }, signal?: AbortSignal) =>
  queryPage<IndexedPathPage>("query_indexed_folder_page", query, signal);

export const rebuildIndexedDrive = (drivePath: string) =>
  invoke<boolean>("rebuild_indexed_drive", { drivePath });

// Quick Move checks a typed local destination before offering it.
export const quickMoveDestinationExists = (path: string) =>
  invoke<boolean>("quick_move_destination_exists", { path });
