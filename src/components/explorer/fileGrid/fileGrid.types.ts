// Grouped prop contracts for the grid view.
// Keeping these sections explicit makes it easier to reason about which
// responsibilities belong to selection, rename, thumbnails, and drag/drop.
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import type { EntryItem } from "@/lib";
import type { ScrollRequest } from "@/hooks";
import type { GridNameEllipsis, GridSize, ThumbnailFit } from "@/modules";
import type { EntryMeta, EntryMetaSource, FileEntry, RenameCommitReason, RequestScopedThumbnails, SetVisibleThumbnails, SortState, ThumbnailSource } from "@/types";

export type FileGridEntryContextTarget = {
  name: string;
  path: string;
  isDir: boolean;
};

export type FileGridViewProps = {
  remote?: boolean;
  remoteProfileId?: string;
  currentPath: string;
  entryByPath: Map<string, FileEntry>;
  items: EntryItem[];
  indexMap?: Map<string, number>;
  loading: boolean;
  searchQuery: string;
  unsupportedNameCount?: number;
  removalScope: string;
  sortState: SortState;
  viewKey: string;
  scrollRestoreKey: string;
  scrollRestoreTop: number;
  scrollRequest?: ScrollRequest | null;
  smoothScroll: boolean;
  canGoUp?: boolean;
  onGoUp?: () => void;
  onClearSearch?: () => void;
};

export type FileGridSelectionProps = {
  pendingDeletePaths: Set<string>;
  pendingTransferPaths: Set<string>;
  selectedPaths: Set<string>;
  onSetSelection: (paths: string[], anchor?: string) => void;
  onSelectItem: (path: string, index: number, event: ReactMouseEvent) => void;
  onClearSelection: () => void;
};

export type FileGridNavigationProps = {
  onOpenDir: (path: string) => void;
  onOpenDirNewTab?: (path: string) => void;
  canBrowseEntry?: (path: string) => boolean;
  onOpenEntry: (path: string) => void;
};

export type FileGridRenameProps = {
  renameTargetPath?: string | null;
  renameValue: string;
  onRenameChange: (value: string) => void;
  onRenameCommit: (reason: RenameCommitReason) => void;
  onRenameCancel: () => void;
};

// Metadata and thumbnails arrive as stable sources. FileGrid subscribes to them
// so that loading updates re-render the grid without re-rendering its parents.
export type FileGridMetadataProps = {
  entryMeta: EntryMetaSource;
  onRequestMeta: (paths: string[]) => Promise<EntryMeta[]>;
};

export type FileGridThumbProps = {
  onVisibleEntries?: (entries: FileEntry[]) => void;
  externalPreview?: (entry: FileEntry) => string | undefined;
  thumbnailsEnabled: boolean;
  thumbnails: ThumbnailSource;
  onRequestThumbs: RequestScopedThumbnails;
  setVisibleThumbnails?: SetVisibleThumbnails;
  thumbnailFit: ThumbnailFit;
  thumbnailAppIcons: boolean;
  thumbnailFolders: boolean;
  thumbnailVideos: boolean;
  thumbnailSvgs: boolean;
  categoryTinting: boolean;
  thumbResetKey?: string;
  presenceEnabled?: boolean;
};

export type FileGridLayoutProps = {
  gridSize: GridSize;
  pane: "main" | "bottom";
  gridAutoColumns: number;
  gridGap: number;
  gridShowSize: boolean;
  gridShowExtension: boolean;
  gridNameEllipsis: GridNameEllipsis;
  gridNameHideExtension: boolean;
  autoViewportWidth?: number;
  onAutoViewportWidthChange?: (width: number) => void;
  resizeDeferred?: boolean;
  onGridColumnsChange?: (columns: number) => void;
};

export type FileGridContextMenuProps = {
  onContextMenu?: (event: ReactPointerEvent) => void;
  onContextMenuDown?: (event: ReactPointerEvent) => void;
  onEntryContextMenu?: (
    event: ReactPointerEvent,
    target: FileGridEntryContextTarget,
  ) => void;
  onEntryContextMenuDown?: (
    event: ReactPointerEvent,
    target: FileGridEntryContextTarget,
  ) => void;
};

export type FileGridPreviewProps = {
  onEntryPreviewPress?: (path: string) => boolean;
  onEntryPreviewRelease?: (path: string) => boolean;
};

export type FileGridDragDropProps = {
  dropTargetPath?: string | null;
  onStartDragOut?: import("@/types").EntryDragHandler;
};

export type FileGridCreationProps = {
  preserveWhitespace?: boolean;
  onCreateFolder: (parentPath: string, name: string) => Promise<unknown> | void;
  onCreateFolderAndGo?: (parentPath: string, name: string) => Promise<unknown> | void;
  onCreateFile: (parentPath: string, name: string) => Promise<unknown> | void;
};

export type FileGridProps = {
  view: FileGridViewProps;
  selection: FileGridSelectionProps;
  navigation: FileGridNavigationProps;
  rename: FileGridRenameProps;
  metadata: FileGridMetadataProps;
  thumbs: FileGridThumbProps;
  grid: FileGridLayoutProps;
  contextMenu: FileGridContextMenuProps;
  preview: FileGridPreviewProps;
  dragDrop: FileGridDragDropProps;
  creation?: FileGridCreationProps;
};
