// Barrel exports for shared type definitions.
export type { EntryDragHandler, EntryDragStart } from "./entryDrag";
export type {
  IndexedDriveState,
  IndexedDriveStatus,
  IndexedEntryKind,
  IndexedPathMatch,
  IndexedPathPage,
  IndexedPathPageQuery,
  IndexedPathQuery,
  IndexedSearchServiceState,
  IndexedSearchServiceStatus,
} from "./indexedSearch";
export type {
  CopyConflict,
  CopyConflictChoice,
  CopyConflictKind,
  CopyOptions,
  CopyPlan,
  CopyReport,
  DeleteReport,
  DirChildrenResult,
  MovedTransferEntry,
  DriveInfo,
  EntryMeta,
  EntryMetaLookup,
  FileEntry,
  FolderThumbSampleBatchOptions,
  FolderThumbSampleBatchResult,
  ListDirOptions,
  ListDirResult,
  ListDirWithParentResult,
  Place,
  RestoreRecycleReport,
  TrashReport,
  TransferMode,
  TransferDestination,
  TransferJobPhase,
  TransferJobKind,
  TransferJobCapabilities,
  TransferJobSnapshot,
  TransferJobStatus,
  TransferReport,
  TransferJobsSnapshotEvent,
  TransferQueueSnapshot,
  TransferProgressEvent,
  TransferWorkEstimate,
  DirChangedEvent,
  DirRenameEvent,
} from "./fs";
export type { EntryMetaSource, LookupSource, ThumbnailSource } from "./lookupSource";
export type {
  ContextMenuItem,
  ContextMenuIcon,
  EntryContextTarget,
  FolderMapCommands,
  PlaceContextSource,
  PlaceContextTarget,
} from "./contextMenu";
export type { FileIconHit } from "./fileIcons";
export type { OpenWithHandler } from "./opener";
export type {
  ConversionItemDraft,
  ConversionMediaKind,
  ConversionModalDraft,
  ConversionModalRequest,
  ConversionOutputMode,
  ConversionVideoEncoder,
  ConversionVideoFormat,
  ConversionVideoPresetId,
  ConversionVideoSpeed,
  ConversionRunPhase,
  ConversionRunState,
  ConversionRuleDraft,
  ConversionRuleOverrideDraft,
  ConversionItemRunStatus,
} from "./conversion";
export type {
  ConversionJobItem,
  ConversionReport,
  ImageConversionJobItem,
  VideoConversionJobItem,
} from "./conversionJobs";
export type { ImageConvertOptions, ImageInfo, ImageTargetFormat } from "./images";
export type { VideoConvertOptions } from "./videos";
export type { ShellAvailability, ShellKind } from "./shells";
export type { FfmpegStatus } from "./ffmpeg";
export type { SortDir, SortKey, SortState } from "./sort";
export type { Tab } from "./tabs";
export type {
  RequestScopedThumbnails,
  SetVisibleThumbnails,
  ThumbnailEvent,
  ThumbnailHit,
  ThumbnailLookup,
  ThumbnailRequest,
  ThumbnailRequestOptions,
  ThumbnailScope,
  ThumbnailView,
} from "./thumbs";
export type { RenameCommitReason, ViewMode } from "./view";
