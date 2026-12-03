// Switches between list and grid file views.
import { Suspense, useCallback, useEffect, useRef } from "react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import type { GridNameEllipsis, GridSize, ThumbnailFit } from "@/modules";
import type { EntryItem } from "@/lib";
import type { ScrollRequest } from "@/hooks";
import type {
  EntryMeta,
  EntryMetaSource,
  FileEntry,
  DriveInfo,
  RenameCommitReason,
  SortState,
  RequestScopedThumbnails,
  SetVisibleThumbnails,
  ThumbnailSource,
  ViewMode,
  Place,
  FolderMapCommands,
} from "@/types";
import { LoadingIndicator } from "@/components/primitives/LoadingIndicator";
import { PerfProfiler } from "@/components/diagnostics/PerfProfiler";
import { StartLander } from "./StartLander";

import { FileList, FileGrid, FolderMap, loadFileList, loadFileGrid } from "./folderRenderers";
import { getPaneSessionStore } from "@/modules/sessionStore";
import { folderPathKey } from "@/lib/paths";

type FileViewProps = {
  pane?: "main" | "bottom";
  viewMode: ViewMode;
  currentPath: string;
  entryByPath: Map<string, FileEntry>;
  items: EntryItem[];
  indexMap?: Map<string, number>;
  loading: boolean;
  showLander: boolean;
  recentJumps: string[];
  onOpenRecent: (path: string) => void;
  onOpenRecentNewTab?: (path: string) => void;
  drives: string[];
  drivesLoaded?: boolean;
  driveInfoLoaded?: boolean;
  driveInfo: DriveInfo[];
  onOpenDrive: (path: string) => void;
  onOpenDriveNewTab?: (path: string) => void;
  places: Place[];
  onOpenPlace: (path: string) => void;
  onOpenPlaceNewTab?: (path: string) => void;
  canGoUp: boolean;
  onGoUp: () => void;
  onClearSearch?: () => void;
  searchQuery: string;
  unsupportedNameCount?: number;
  confirmedQueryKey?: string | null;
  viewKey: string;
  scrollRestoreKey: string;
  scrollRestoreTop: number;
  scrollRequest?: ScrollRequest | null;
  smoothScroll: boolean;
  pendingDeletePaths: Set<string>;
  pendingTransferPaths: Set<string>;
  sortState: SortState;
  onSortChange: (next: SortState) => void;
  selectedPaths: Set<string>;
  onSetSelection: (paths: string[], anchor?: string) => void;
  onOpenDir: (path: string, intent?: "listing") => void;
  onOpenDirNewTab?: (path: string) => void;
  onOpenEntry: (path: string) => void;
  onSelectItem: (path: string, index: number, event: ReactMouseEvent) => void;
  onClearSelection: () => void;
  onCreateFolder: (parentPath: string, name: string) => void | Promise<unknown>;
  onCreateFolderAndGo?: (parentPath: string, name: string) => void | Promise<unknown>;
  onCreateFile: (parentPath: string, name: string) => void | Promise<unknown>;
  renameTargetPath?: string | null;
  renameValue: string;
  onRenameChange: (value: string) => void;
  onRenameCommit: (reason: RenameCommitReason) => void;
  onRenameCancel: () => void;
  // Stable sources: the grid and list subscribe to them so that loading
  // metadata and thumbnails re-renders only the visible view.
  entryMeta: EntryMetaSource;
  onRequestMeta: (paths: string[]) => Promise<EntryMeta[]>;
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
  gridSize: GridSize;
  gridAutoColumns: number;
  gridGap: number;
  gridShowSize: boolean;
  gridShowExtension: boolean;
  gridNameEllipsis: GridNameEllipsis;
  gridNameHideExtension: boolean;
  gridResizeDeferred?: boolean;
  thumbResetKey?: string;
  presenceEnabled?: boolean;
  onGridColumnsChange?: (columns: number) => void;
  onContextMenu?: (event: ReactPointerEvent) => void;
  onContextMenuDown?: (event: ReactPointerEvent) => void;
  onEntryContextMenu?: (
    event: ReactPointerEvent,
    target: { name: string; path: string; isDir: boolean },
  ) => void;
  onEntryContextMenuDown?: (
    event: ReactPointerEvent,
    target: { name: string; path: string; isDir: boolean },
  ) => void;
  // Folder map nodes open the shared folder menu, with the map's own commands on top.
  folderMapCommands?: FolderMapCommands;
  onEntryPreviewPress?: (path: string) => boolean;
  onEntryPreviewRelease?: (path: string) => boolean;
  dropTargetPath?: string | null;
  onStartDragOut?: import("@/types").EntryDragHandler;
};

// The most recently selected folder in the list or grid, which the map opens on.
const selectedFolder = (selected: Set<string>, entries: Map<string, FileEntry>) => {
  let folder: string | undefined;
  for (const path of selected) if (entries.get(path)?.isDir) folder = path;
  return folder;
};

export const FileView = ({
  pane = "main",
  viewMode,
  currentPath,
  showLander,
  recentJumps,
  onOpenRecent,
  onOpenRecentNewTab,
  drives,
  drivesLoaded,
  driveInfoLoaded,
  driveInfo,
  onOpenDrive,
  onOpenDriveNewTab,
  places,
  onOpenPlace,
  onOpenPlaceNewTab,
  canGoUp,
  onGoUp,
  onClearSearch,
  thumbnailsEnabled,
  thumbnails,
  onRequestThumbs,
  setVisibleThumbnails,
  thumbnailFit,
  thumbnailAppIcons,
  thumbnailFolders,
  thumbnailVideos,
  thumbnailSvgs,
  categoryTinting,
  gridSize,
  gridAutoColumns,
  gridGap,
  gridShowSize,
  gridShowExtension,
  gridNameEllipsis,
  gridNameHideExtension,
  gridResizeDeferred,
  thumbResetKey,
  presenceEnabled = true,
  onGridColumnsChange,
  dropTargetPath,
  onStartDragOut,
  onEntryContextMenu,
  onEntryContextMenuDown,
  onEntryPreviewPress,
  onEntryPreviewRelease,
  smoothScroll,
  pendingDeletePaths,
  pendingTransferPaths,
  sortState,
  onSortChange,
  onContextMenuDown,
  onCreateFolder,
  onCreateFolderAndGo,
  onCreateFile,
  ...viewProps
}: FileViewProps) => {
  const useSession = getPaneSessionStore(pane);
  const visit = useSession(s => s.tabs.find(tab => tab.id === s.activeTabId)?.mapVisit);
  const removalScope = JSON.stringify([viewProps.viewKey, viewProps.confirmedQueryKey, viewProps.searchQuery, sortState.key, sortState.dir]);
  // Cache the last stable auto-grid width so we can avoid a layout jump
  // when the new-tab lander temporarily unmounts the grid.
  const autoGridViewportWidthRef = useRef<number | null>(null);
  useEffect(() => {
    // Warm both heavy views so switching away from lander avoids chunk-load stalls.
    void loadFileList();
    void loadFileGrid();
  }, []);
  const handleAutoGridViewportWidth = useCallback((width: number) => {
    autoGridViewportWidthRef.current = width;
  }, []);

  // Keep the heavy views lazy-loaded but render-driven.
  if (showLander) {
    return (
      <StartLander
        pane={pane}
        recentJumps={recentJumps}
        onOpenRecent={onOpenRecent}
        onOpenRecentNewTab={onOpenRecentNewTab}
        drives={drives}
        drivesLoaded={drivesLoaded}
        driveInfoLoaded={driveInfoLoaded}
        driveInfo={driveInfo}
        onOpenDrive={onOpenDrive}
        onOpenDriveNewTab={onOpenDriveNewTab}
        places={places}
        onOpenPlace={onOpenPlace}
        onOpenPlaceNewTab={onOpenPlaceNewTab}
      />
    );
  }
  if (visit && viewProps.loading && folderPathKey(visit.path) === folderPathKey(currentPath)) {
    return <div className="loading-splash"><LoadingIndicator /></div>;
  }
  return (
    <Suspense
      fallback={
        <div className="loading-splash">
          <LoadingIndicator />
        </div>
      }
    >
      {visit && folderPathKey(visit.path) === folderPathKey(currentPath) ? (
        <FolderMap key={visit.id} visit={visit} entries={viewProps.entryByPath} onBrowse={viewProps.onOpenDir} pane={pane}
          onOpenNewTab={viewProps.onOpenDirNewTab} commands={viewProps.folderMapCommands}
          focus={selectedFolder(viewProps.selectedPaths, viewProps.entryByPath)} />
      ) : viewMode === "thumbs" ? (
        <PerfProfiler id="file-grid">
          <FileGrid
            view={{
              ...viewProps,
              removalScope,
              sortState,
              currentPath,
              smoothScroll,
              canGoUp,
              onGoUp,
              onClearSearch,
            }}
            selection={{
              pendingDeletePaths,
              pendingTransferPaths,
              selectedPaths: viewProps.selectedPaths,
              onSetSelection: viewProps.onSetSelection,
              onSelectItem: viewProps.onSelectItem,
              onClearSelection: viewProps.onClearSelection,
            }}
            navigation={{
              onOpenDir: viewProps.onOpenDir,
              onOpenDirNewTab: viewProps.onOpenDirNewTab,
              onOpenEntry: viewProps.onOpenEntry,
            }}
            rename={{
              renameTargetPath: viewProps.renameTargetPath,
              renameValue: viewProps.renameValue,
              onRenameChange: viewProps.onRenameChange,
              onRenameCommit: viewProps.onRenameCommit,
              onRenameCancel: viewProps.onRenameCancel,
            }}
            metadata={{
              entryMeta: viewProps.entryMeta,
              onRequestMeta: viewProps.onRequestMeta,
            }}
            thumbs={{
              thumbnailsEnabled,
              thumbnails,
              onRequestThumbs,
              setVisibleThumbnails,
              thumbnailFit,
              thumbnailAppIcons,
              thumbnailFolders,
              thumbnailVideos,
              thumbnailSvgs,
              categoryTinting,
              thumbResetKey,
              presenceEnabled,
            }}
            grid={{
              pane,
              gridSize,
              gridAutoColumns,
              gridGap,
              gridShowSize,
              gridShowExtension,
              gridNameEllipsis,
              gridNameHideExtension,
              resizeDeferred: gridResizeDeferred,
              autoViewportWidth: autoGridViewportWidthRef.current ?? undefined,
              onAutoViewportWidthChange: handleAutoGridViewportWidth,
              onGridColumnsChange,
            }}
            contextMenu={{
              onContextMenu: viewProps.onContextMenu,
              onContextMenuDown,
              onEntryContextMenu,
              onEntryContextMenuDown,
            }}
            preview={{
              onEntryPreviewPress,
              onEntryPreviewRelease,
            }}
            dragDrop={{
              dropTargetPath,
              onStartDragOut,
            }}
            creation={{
              onCreateFolder,
              onCreateFolderAndGo,
              onCreateFile,
            }}
          />
        </PerfProfiler>
      ) : (
        <PerfProfiler id="file-list">
          <FileList
            view={{
              ...viewProps,
              removalScope,
              sortState,
              currentPath,
              smoothScroll,
              canGoUp,
              onGoUp,
              onClearSearch,
            }}
            selection={{
              pendingDeletePaths,
              pendingTransferPaths,
              selectedPaths: viewProps.selectedPaths,
              onSetSelection: viewProps.onSetSelection,
              onSelectItem: viewProps.onSelectItem,
              onClearSelection: viewProps.onClearSelection,
            }}
            navigation={{
              onOpenDir: viewProps.onOpenDir,
              onOpenDirNewTab: viewProps.onOpenDirNewTab,
              onOpenEntry: viewProps.onOpenEntry,
            }}
            rename={{
              renameTargetPath: viewProps.renameTargetPath,
              renameValue: viewProps.renameValue,
              onRenameChange: viewProps.onRenameChange,
              onRenameCommit: viewProps.onRenameCommit,
              onRenameCancel: viewProps.onRenameCancel,
            }}
            metadata={{
              entryMeta: viewProps.entryMeta,
              onRequestMeta: viewProps.onRequestMeta,
            }}
            list={{
              onSortChange,
              categoryTinting,
              nameEllipsis: gridNameEllipsis,
              hideExtension: gridNameHideExtension,
              presenceEnabled,
            }}
            contextMenu={{
              onContextMenu: viewProps.onContextMenu,
              onContextMenuDown,
              onEntryContextMenu,
              onEntryContextMenuDown,
            }}
            preview={{
              onEntryPreviewPress,
              onEntryPreviewRelease,
            }}
            dragDrop={{
              dropTargetPath,
              onStartDragOut,
            }}
            creation={{
              onCreateFolder,
              onCreateFolderAndGo,
              onCreateFile,
            }}
          />
        </PerfProfiler>
      )}
    </Suspense>
  );
};
