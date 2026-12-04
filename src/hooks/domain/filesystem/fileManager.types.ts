// Shared file manager types used across focused filesystem hooks.
import type { EntryMeta, ListDirOptions, ListDirWithParentResult, SortState } from "@/types";
import type { LinkedNavigation } from "@/modules/paneLinkNavigation";

export type StatusLevel = "idle" | "loading" | "error";

export type StatusState = {
  level: StatusLevel;
  message: string;
};

export type ListDirQuery = {
  sort: SortState;
  search: string;
};

export type LoadDirOptions = ListDirOptions & {
  force?: boolean;
  silent?: boolean;
  suppressError?: boolean;
  reuseNameSnapshot?: boolean;
  // Watched entries that changed. When the displayed listing can absorb them,
  // only these rows are read again instead of the whole folder.
  changedPaths?: readonly string[];
  linked?: LinkedNavigation & { onCommit: () => void };
};

export type DirCacheEntry = ListDirWithParentResult;

export type MetaRequestOptions = {
  defer?: boolean;
  // Queue a watcher invalidation even when metadata is already cached.
  force?: boolean;
  // For a watched file, report if retries could not confirm that it still exists.
  onFileChecked?: (path: string, meta: EntryMeta | null) => void;
};

export type RenameRequest = {
  path: string;
  nextName: string;
  expectedIdentity?: string;
  updateFolderLocations?: boolean;
};

export type RenameFailure = {
  path: string;
  nextName: string;
  message: string;
};

export type RenameBatchResult = {
  renamed: Map<string, string>;
  failures: RenameFailure[];
};

export type FileManagerDebug = ((...args: unknown[]) => void) & {
  enabled?: boolean;
};
