// Barrel exports for native API wrappers.
export type { DragOutcome } from "./drag";
export { cancelDragStart, fileDropListenerReady, releaseDropStage, startDrag } from "./drag";
export { finishFileCut, getFileClipboard, setFileClipboard } from "./clipboard";
export {
  getIndexedSearchCatalogPath,
  getIndexedSearchSnapshot,
  nudgeIndexedSearch,
  setIndexedSearchEnabled,
  queryIndexedPathPage,
  queryIndexedPaths,
  rebuildIndexedDrive,
} from "./indexedSearch";
export { getShellAvailability, openShell } from "./shells";
export { getFfmpegStatus, installFfmpeg } from "./ffmpeg";
export { showShellContextMenu, type ShellMenuTarget } from "./shellContextMenu";
export {
  copyEntries,
  createFile,
  createFolder,
  createTrackedFolder,
  deleteEntries,
  ensureDir,
  cancelTransferJob,
  getDrives,
  getHome,
  inspectOverwriteTargets,
  equivalentDropNames,
  plainDirectories,
  matchingDropPaths,
  getPlaces,
  listTransferJobs,
  listDir,
  listDirWithParent,
  loadDriveInfo,
  listFolderThumbSamplesBatch,
  parentDir,
  pauseTransferJob,
  planCopyEntries,
  removeCreatedFolderIfEmpty,
  restoreRecycleItems,
  resumeTransferJob,
  transferEntries,
  renameEntry,
  validateBatchRename,
  startDirWatch,
  statEntries,
  statDirChildren,
  stopDirWatch,
  trashEntries,
} from "./fs";
export {
  listOpenWithHandlers,
  openPath,
  openPathProperties,
  openPathWithDialog,
  openPathWithHandler,
} from "./opener";
export { getImageInfo } from "./images";
export { getLogFolder, logFrontendError } from "./diagnostics";
export { convertMediaEntries } from "./conversion";
export { getFileIcons, toFileIconUrl } from "./fileIcons";
export {
  clearThumbCache,
  getThumbCacheDir,
  getThumbCacheSize,
  requestThumbnails,
  setThumbPaused,
  toThumbnailUrl,
} from "./thumbs";
