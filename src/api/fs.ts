// Tauri-backed filesystem API calls.
import { invoke } from "@tauri-apps/api/core";
import type { CreatedFolder, ReviewedOverwrites } from "@/types/fs";
import type {
  CopyOptions,
  CopyPlan,
  CopyReport,
  DeleteReport,
  DirChildrenResult,
  DriveInfo,
  EntryMeta,
  FolderThumbSampleBatchOptions,
  FolderThumbSampleBatchResult,
  ListDirOptions,
  ListDirResult,
  ListDirWithParentResult,
  Place,
  RestoreRecycleReport,
  TransferMode,
  TransferQueueSnapshot,
  TransferReport,
  TrashReport,
} from "@/types";

export const getHome = () => invoke<string | null>("get_home");

export const getPlaces = () => invoke<Place[]>("get_places");

export const getDrives = () => invoke<string[]>("list_drives");

export const ensureDir = (path: string) => invoke<void>("ensure_dir", { path });

export const createFolder = (path: string) => invoke<void>("create_folder", { path });

export const createTrackedFolder = (parent: string, name: string) =>
  invoke<CreatedFolder>("create_tracked_folder", { parent, name });

export const removeCreatedFolderIfEmpty = (folder: CreatedFolder) =>
  invoke<boolean>("remove_created_folder_if_empty", { folder });

export const createFile = (path: string) => invoke<void>("create_file", { path });

export const getDriveInfo = (path: string) => invoke<DriveInfo>("drive_info", { path });

// Ask every drive at once and pass on each answer as it arrives, so a slow drive
// (often a network share) can't hold back the others. A drive that fails reports no details.
export const loadDriveInfo = (paths: string[], onInfo: (info: DriveInfo) => void) =>
  Promise.all(paths.map((path) => getDriveInfo(path).then(
    onInfo,
    () => onInfo({ path, free: null, total: null }),
  )));

export const listDir = (path: string, options?: ListDirOptions) =>
  invoke<ListDirResult>("list_dir", { path, options });

export const listDirWithParent = (path: string, options?: ListDirOptions) =>
  invoke<ListDirWithParentResult>("list_dir_with_parent", { path, options });

export const statEntries = (paths: string[]) =>
  invoke<EntryMeta[]>("stat_entries", { paths });

// Fresh listing rows for changed direct children of a folder.
export const statDirChildren = (folder: string, paths: readonly string[], showHidden = true) =>
  invoke<DirChildrenResult>("stat_dir_children", { folder, paths, showHidden });

export const inspectOverwriteTargets = (paths: string[]) =>
  invoke<Record<string, string>>("inspect_overwrite_targets", { paths });

// Which paths are ordinary folders that a transfer can merge into.
export const plainDirectories = (paths: string[]) =>
  invoke<boolean[]>("plain_directories", { paths });

export const equivalentDropNames = (directory: string, names: string[]) =>
  invoke<Record<string, string>>("equivalent_drop_names", { directory, names });

export const matchingDropPaths = (destination: string, paths: string[], allowMissing = false) =>
  invoke<string[]>("matching_drop_paths", { destination, paths, ...(allowMissing && { allowMissing }) });

export const listFolderThumbSamplesBatch = (
  folderPaths: string[],
  options: FolderThumbSampleBatchOptions,
) =>
  invoke<FolderThumbSampleBatchResult[]>("list_folder_thumb_samples_batch", {
    folderPaths,
    options,
  });

export const parentDir = (path: string) => invoke<string | null>("parent_dir", { path });

export const copyEntries = (
  paths: string[],
  destination: string,
  options?: CopyOptions,
  transferId?: string,
) => invoke<CopyReport>("copy_entries", { paths, destination, options, transferId });

export const planCopyEntries = (paths: string[], destination: string) =>
  invoke<CopyPlan>("plan_copy_entries", { paths, destination });

export const transferEntries = (
  paths: string[],
  destination: string,
  options?: {
    mode?: TransferMode;
    overwrite?: boolean;
    reviewedOverwrites?: ReviewedOverwrites;
    mergeFolders?: string[];
    skippedByPrompt?: number;
    protectedFolder?: CreatedFolder;
    expectedSources?: Record<string, string>;
  },
  transferId?: string,
  dropStage?: number,
) =>
  invoke<TransferReport>("transfer_entries", {
    paths,
    destination,
    options,
    transferId,
    dropStage,
  });

export const listTransferJobs = () =>
  invoke<TransferQueueSnapshot>("list_transfer_jobs");

export const pauseTransferJob = (jobId: string) =>
  invoke<boolean>("pause_transfer_job", { jobId });

export const resumeTransferJob = (jobId: string) =>
  invoke<boolean>("resume_transfer_job", { jobId });

export const cancelTransferJob = (jobId: string) =>
  invoke<boolean>("cancel_transfer_job", { jobId });

export const deleteEntries = (
  paths: string[],
  transferId?: string,
  expectedIdentities?: Record<string, string>,
) => invoke<DeleteReport>("delete_entries", { paths, transferId, expectedIdentities });

export const trashEntries = (paths: string[], transferId?: string) =>
  invoke<TrashReport>("trash_entries", { paths, transferId });

export const restoreRecycleItems = (receiptId: string) =>
  invoke<RestoreRecycleReport>("restore_recycle_items", { receiptId });

export const renameEntry = (path: string, newName: string, expectedIdentity?: string, operationId?: string) =>
  invoke<{ path: string; identity: string | null }>("rename_entry", {
    path, newName, expectedIdentity, operationId,
  });

export const validateBatchRename = (requests: { path: string; nextName: string }[]) =>
  invoke<(string | null)[]>("validate_batch_rename", { requests });

// Blocking workers may finish out of order as navigation crosses slow drives.
let watchGeneration = 0;
const nextWatchGeneration = () => {
  watchGeneration = Math.max(Date.now(), watchGeneration + 1);
  return watchGeneration;
};

export const startDirWatch = (path: string, pane: "main" | "bottom" = "main", restart?: boolean) =>
  invoke<void>("start_dir_watch", { path, pane, generation: nextWatchGeneration(), restart });

export const stopDirWatch = (pane: "main" | "bottom" = "main") =>
  invoke<void>("stop_dir_watch", { pane, generation: nextWatchGeneration() });

// An overwrite that was interrupted and left the previous version beside the destination.
export type OverwriteNotice = {
  id: string;
  destination: string;
  conversionOutput?: string;
  previous: string | null;
  incoming: string | null;
  message: string;
};

export const listLocalOverwriteRecovery = () => invoke<OverwriteNotice[]>("local_overwrite_recovery");
export const acknowledgeLocalOverwrite = (id: string) => invoke<void>("acknowledge_local_overwrite", { id });
