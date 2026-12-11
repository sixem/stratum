import type { SortState } from "./sort";
import type { IndexedDriveStatus } from "./indexedSearch";

export type FileEntry = {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink?: boolean;
  symlinkTarget?: "file" | "directory" | "unavailable";
  size: number | null;
  modified: number | null;
};

export type ListDirOptions = {
  sort?: SortState;
  search?: string;
  fast?: boolean;
  includeMeta?: boolean;
  // Optional request generation so the backend can cancel stale scans.
  generation?: number;
  pane?: "main" | "bottom";
  // Reuse the matching native, unfiltered name-sorted listing when available.
  snapshotGeneration?: number;
  captureNameSnapshot?: boolean;
  // False leaves out items Windows marks hidden. Omitted lists everything.
  showHidden?: boolean;
};

export type ListDirResult = {
  entries: FileEntry[];
  totalCount: number;
  unsupportedNameCount: number;
};

export type ListDirWithParentResult = ListDirResult & {
  parentPath: string | null;
};

// Fresh rows for direct children a folder watch reported as changed.
export type DirChildrenResult = {
  // Entries that still exist; missing paths are left out.
  entries: FileEntry[];
  // An existing entry has a name the listing hides, so only a full listing can count it.
  unsupported: boolean;
};

export type Place = {
  hostId?: string;
  name: string;
  path: string;
  // Pinned places are shown before normal places in sidebar lists.
  pinned?: boolean;
  pinColor?: string;
};

export type EntryMeta = {
  path: string;
  size: number | null;
  modified: number | null;
};

export type EntryMetaLookup = Pick<ReadonlyMap<string, EntryMeta>, "get" | "has">;

export type FolderThumbSampleBatchOptions = {
  allowVideos: boolean;
  allowSvgs: boolean;
};

export type FolderThumbSampleBatchResult = {
  folderPath: string;
  samplePath: string | null;
  status: "ok" | "empty" | "error";
};

export type DriveInfo = {
  path: string;
  free: number | null;
  total: number | null;
  label?: string | null;
  // Frontend-only joined state from the indexed-search service.
  indexStatus?: IndexedDriveStatus | null;
};

export type CopyReport = {
  status: TransferTerminalStatus;
  published: boolean;
  copied: number;
  skipped: number;
  failures: string[];
  folderBackups?: string[];
};

export type CopyConflictKind =
  | "fileToFile"
  | "fileToDirectory"
  | "directoryToFile"
  | "directoryToDirectory";

export type CopyConflict = {
  sourcePath: string;
  destinationPath: string;
  destinationVersion: string | null;
  kind: CopyConflictKind;
};

export type CopyPlan = {
  conflicts: CopyConflict[];
  // Selected folders that land on an existing folder of the same name.
  folders: CopyConflict[];
  work: { fileCount: number; byteCount: number };
};

export type CopyConflictChoice = Pick<CopyConflict, "sourcePath" | "destinationPath"> & (
  | { action: "overwrite"; destinationVersion: string | null }
  | { action: "skip" }
);

export type CopyOptions = {
  decisions: CopyConflictChoice[];
  work?: CopyPlan["work"];
  // Folder sources that merge into an existing folder of the same name.
  mergeFolders?: string[];
};

export type TransferMode = "copy" | "move" | "auto";
export type ReviewedOverwrites = Record<string, { destinationPath: string; destinationVersion: string }>;

export type MovedTransferEntry = {
  sourcePath: string;
  destinationPath: string;
  identity: string | null;
};

export type CreatedFolder = { path: string; identity: string };

export type TransferReport = {
  status: TransferTerminalStatus;
  published: boolean;
  copied: number;
  moved: number;
  skipped: number;
  cancelled: boolean;
  failures: string[];
  folderBackups?: string[];
  movedEntries: MovedTransferEntry[];
};

export type TransferTerminalStatus = "completed" | "cancelled" | "failed";

export type TransferJobStatus =
  | "queued"
  | "running"
  | "paused"
  | TransferTerminalStatus;

export type TransferJobKind =
  | "transfer"
  | "copy"
  | "move"
  | "delete"
  | "trash"
  | "conversion";

export type TransferJobPhase = "planning" | "ready" | "executing" | "finalizing";

export type TransferJobCapabilities = {
  canPause: boolean;
  canCancel: boolean;
};

export type TransferWorkEstimate = {
  rootsTotal: number;
  rootsCompleted: number;
  filesTotal?: number | null;
  filesCompleted: number;
  bytesTotal?: number | null;
  bytesCompleted: number;
};

export type TransferDestination = {
  folderPath: string;
  entryPath?: string;
};

export type TransferOutcomeCounts = { copied: number; moved: number; skipped: number; failed: number };

export type TransferJobSnapshot = {
  id: string;
  kind: TransferJobKind;
  status: TransferJobStatus;
  phase: TransferJobPhase;
  capabilities: TransferJobCapabilities;
  currentPath?: string | null;
  destination?: TransferDestination;
  counts?: TransferOutcomeCounts;
  work: TransferWorkEstimate;
};

export type TransferQueueSnapshot = {
  revision: number;
  activeJobs: TransferJobSnapshot[];
  queuedJobs: TransferJobSnapshot[];
  completedJobs: TransferJobSnapshot[];
};

// Emitted while a copy/move operation progresses.
export type TransferProgressEvent = {
  id: string;
  processed: number;
  total: number;
  currentPath?: string | null;
  currentBytes?: number | null;
  currentTotalBytes?: number | null;
  progressPercent?: number | null;
  statusText?: string | null;
  rateText?: string | null;
  completedItems?: { path: string; sourceRemoved: boolean }[];
};

export type TransferJobsSnapshotEvent = TransferQueueSnapshot;

export type DeleteReport = {
  deleted: number;
  skipped: number;
  cancelled: boolean;
  failures: string[];
};

export type TrashReport = {
  deleted: number;
  skipped: number;
  cancelled: boolean;
  failures: string[];
  failedPaths: string[];
  fallbackIdentities: Record<string, string>;
  recycleUndoReceipt: string | null;
};

export type RestoreRecycleReport = {
  restoredPaths: string[];
  failures: string[];
  canRetry: boolean;
};

// Emitted when the native watcher detects a change in a watched directory.
// The native watcher merges notifications into one event per short window.
export type DirChangedEvent = {
  path: string;
  // Entries that were created, removed or otherwise changed.
  paths?: string[];
  // Entries that were only written to, so only their size or date changed.
  writtenPaths?: string[];
  // Too many entries changed to list them; the folder should be listed again.
  overflow?: boolean;
  rescan?: boolean;
  watchFailed?: boolean;
};

// Emitted when the native watcher detects a rename in a watched directory.
export type DirRenameEvent = {
  path: string;
  from: string;
  to: string;
  // Paths reported by the native watcher (when available).
  paths?: string[];
};
