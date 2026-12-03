// Translates the shell data + interaction models into the render-facing slices
// consumed by AppContent, status UI, and overlay builders.
// Thumbnails and entry metadata are passed on as stable sources; the views that
// display them subscribe, so their loading never re-renders this shell.
import { useMemo } from "react";
import { useCountLabel, type SelectionStatus } from "@/hooks/domain/metadata/useStatusLabels";
import { staticLookupSource } from "@/lib/lookupStore";
import { usePendingFilePaths } from "@/modules/transferStore";
import type { EntryMetaLookup, FileEntry } from "@/types";
import { useAppFileViewController } from "../useAppFileViewController";
import type { UseShellViewModelOptions } from "./shellViewModel.types";
import type { ShellViewDataPipeline } from "./useShellViewDataPipeline";
import type { ShellViewInteractionModel } from "./useShellViewInteractions";

const EMPTY_GALLERY: FileEntry[] = [];

type UseShellFileViewAssemblyOptions = Pick<
  UseShellViewModelOptions,
  | "fileManager"
  | "settings"
  | "tabSession"
  | "fileDrop"
  | "scrollState"
  | "resolvedView"
  | "viewState"
  | "navigationController"
  | "places"
> & {
  dataPipeline: ShellViewDataPipeline;
  interactionModel: ShellViewInteractionModel;
};

export const useShellFileViewAssembly = ({
  fileManager,
  settings,
  tabSession,
  fileDrop,
  scrollState,
  resolvedView,
  viewState,
  navigationController,
  places,
  dataPipeline,
  interactionModel,
}: UseShellFileViewAssemblyOptions) => {
  const { pendingDeletePaths, pendingTransferPaths } = usePendingFilePaths();
  const countLabel = useCountLabel({
    isFiltered: dataPipeline.isFiltered,
    visibleCount: dataPipeline.visibleCount,
    totalCount: dataPipeline.resolvedTotalCount,
    unsupportedNameCount: resolvedView.unsupportedNameCount,
    currentDriveInfo: dataPipeline.currentDriveInfo,
  });
  // The selection size label reads metadata inside the status bar, so metadata
  // loading never re-renders the app shell.
  const selectionHidden = resolvedView.showLander || !!resolvedView.activeTab?.mapVisit;
  const selectionStatus = useMemo<SelectionStatus | null>(
    () => selectionHidden ? null : { selected: interactionModel.selected, entryMeta: fileManager.entryMeta },
    [fileManager.entryMeta, interactionModel.selected, selectionHidden],
  );
  // A remote gallery carries its own listing metadata, which changes only with the gallery.
  const remoteGalleryEntries = interactionModel.previewGallery?.remote
    ? interactionModel.previewGallery.entryByPath
    : null;
  const previewEntryMeta = useMemo(
    () => remoteGalleryEntries ? staticLookupSource<EntryMetaLookup>(remoteGalleryEntries) : fileManager.entryMeta,
    [fileManager.entryMeta, remoteGalleryEntries],
  );

  const { fileViewProps, layoutClass, layoutContextMenu, layoutContextMenuDown } =
    useAppFileViewController({
      sidebarOpen: resolvedView.sidebarOpen,
      showLander: resolvedView.showLander,
      onLayoutContextMenu: interactionModel.handleLayoutContextMenu,
      onLayoutContextMenuDown: interactionModel.handleLayoutContextMenuDown,
      fileViewOptions: {
        view: {
          currentPath: resolvedView.viewPath,
          viewMode: resolvedView.viewMode,
          entryByPath: interactionModel.viewModel.entryByPath,
          items: interactionModel.viewModel.items,
          indexMap: interactionModel.viewModel.indexMap,
          loading: resolvedView.viewLoading,
          showLander: resolvedView.showLander,
          searchQuery: viewState.deferredSearchValue,
          unsupportedNameCount: resolvedView.unsupportedNameCount,
          confirmedQueryKey: fileManager.confirmedQueryKey,
          viewKey: resolvedView.viewKey,
          scrollRestoreKey: resolvedView.viewKey,
          scrollRestoreTop: resolvedView.scrollRestoreTop,
          scrollRequest: scrollState.scrollRequest,
          smoothScroll: settings.smoothScroll,
          pendingDeletePaths,
          pendingTransferPaths,
          sortState: resolvedView.sortState,
          canGoUp: resolvedView.canGoUp,
        },
        navigation: {
          recentJumps: tabSession.recentJumps,
          onOpenRecent: viewState.browseFromView,
          onOpenRecentNewTab: navigationController.handleOpenInNewTab,
          drives: fileManager.drives,
          drivesLoaded: fileManager.drivesLoaded,
          driveInfoLoaded: fileManager.driveInfoLoaded,
          driveInfo: fileManager.driveInfo,
          onOpenDrive: navigationController.handleSelectDrive,
          onOpenDriveNewTab: navigationController.handleOpenInNewTab,
          places,
          onOpenPlace: navigationController.handleSelectPlace,
          onOpenPlaceNewTab: navigationController.handleOpenInNewTab,
          onGoUp: viewState.handleUp,
          onClearSearch: viewState.clearSearchAndFocusView,
          onOpenDir: viewState.browseFromView,
          onOpenDirNewTab: navigationController.handleOpenInNewTab,
          onOpenEntry: fileManager.openEntry,
        },
        selection: {
          selectedPaths: interactionModel.selected,
          onSetSelection: interactionModel.handleSelectionChange,
          onSelectItem: interactionModel.handleSelectItemWithRename,
          onClearSelection: interactionModel.handleClearSelection,
        },
        creation: {
          onCreateFolder: interactionModel.handleCreateFolder,
          onCreateFolderAndGo: interactionModel.handleCreateFolderAndGo,
          onCreateFile: interactionModel.handleCreateFile,
        },
        rename: {
          renameTargetPath: interactionModel.renameTarget?.path ?? null,
          renameValue: interactionModel.renameValue,
          onRenameChange: interactionModel.setRenameValue,
          onRenameCommit: interactionModel.handleRenameCommit,
          onRenameCancel: interactionModel.handleRenameCancel,
        },
        metadata: {
          entryMeta: fileManager.entryMeta,
          onRequestMeta: fileManager.requestEntryMeta,
        },
        thumbnails: {
          thumbnailsEnabled: settings.thumbnailsEnabled,
          thumbnails: dataPipeline.thumbnails,
          onRequestThumbs: dataPipeline.requestThumbnails,
          setVisibleThumbnails: dataPipeline.setVisibleThumbnails,
          thumbnailFit: settings.thumbnailFit,
          thumbnailAppIcons: settings.thumbnailAppIcons,
          thumbnailFolders: settings.thumbnailFolders,
          thumbnailVideos: settings.thumbnailVideos,
          thumbnailSvgs: settings.thumbnailSvgs,
          categoryTinting: settings.categoryTinting,
          thumbResetKey: dataPipeline.thumbnailResetKey,
          presenceEnabled: dataPipeline.presenceEnabled,
        },
        grid: {
          gridSize: settings.gridSize,
          gridAutoColumns: settings.gridAutoColumns,
          gridGap: settings.gridGap,
          gridShowSize: settings.gridShowSize,
          gridShowExtension: settings.gridShowExtension,
          gridNameEllipsis: settings.gridNameEllipsis,
          gridNameHideExtension: settings.gridNameHideExtension,
          onGridColumnsChange: interactionModel.handleGridColumnsChange,
        },
        contextMenu: {
          onContextMenu: interactionModel.handleLayoutContextMenu,
          onContextMenuDown: interactionModel.handleLayoutContextMenuDown,
          onEntryContextMenu: interactionModel.handleEntryContextMenu,
          onEntryContextMenuDown: interactionModel.handleEntryContextMenuDown,
          folderMapCommands: interactionModel.folderMapCommands,
        },
        dragDrop: {
          dropTargetPath: fileDrop.dropTargetPath,
          onStartDragOut: interactionModel.handleStartDragOut,
        },
        preview: {
          onEntryPreviewPress: interactionModel.handlePreviewPress,
          onEntryPreviewRelease: interactionModel.handlePreviewRelease,
        },
        sort: {
          onSortChange: navigationController.handleSortChange,
        },
      },
    });

  return {
    view: {
      layoutClass,
      folderBusy: fileManager.loading,
      folderFailed: resolvedView.viewLoading && fileManager.failedPath === resolvedView.viewPath,
      onRetryFolder: interactionModel.handleManualRefresh,
      mainRef: viewState.mainRef,
      activeTabId: resolvedView.activeTabId,
      onSelectTab: navigationController.handleSelectTab,
      onContextMenu: layoutContextMenu,
      onContextMenuDown: layoutContextMenuDown,
      fileViewProps,
      bottomMenu: interactionModel.bottomMenu,
      paneCommandsBlocked: dataPipeline.smartTabBlocked || interactionModel.previewOpen,
      mainPreview: interactionModel.mainPreview,
      bottomPreview: interactionModel.bottomPreview,
    },
    selection: {
      statusBar: {
        message: fileManager.status.message,
        level: fileManager.status.level,
        countLabel: resolvedView.showLander ? "" : countLabel,
      },
      selectionStatus,
    },
    preview: {
      open: interactionModel.previewOpen,
    },
    navigationContext: {
      filterSelectionKeys: interactionModel.filterSelectionKeys,
      handleManualRefresh: interactionModel.handleManualRefresh,
      handlePlaceTargetContextMenu: interactionModel.handlePlaceTargetContextMenu,
      handlePlaceTargetContextMenuDown: interactionModel.handlePlaceTargetContextMenuDown,
    },
    overlayContext: {
      indexedSearch: {
        ...interactionModel.indexedSearch,
        thumbnailsEnabled: settings.thumbnailsEnabled,
        thumbnailOptions: dataPipeline.thumbnailOptions,
        thumbnailOptionsKey: dataPipeline.thumbnailOptionsKey,
        thumbnailResetKey: dataPipeline.thumbnailResetKey,
      },
      contextMenuItems: interactionModel.contextMenuItems,
      contextMenuOpen: interactionModel.contextMenuOpen,
      previewOpen: interactionModel.previewOpen,
      previewPath: interactionModel.previewPath,
      galleryItems: interactionModel.previewGallery?.items ?? EMPTY_GALLERY,
      galleryEntries: interactionModel.previewGallery?.entryByPath,
      remotePreview: interactionModel.previewGallery?.remote,
      galleryOrigin: interactionModel.previewGallery?.origin,
      entryMeta: previewEntryMeta,
      thumbnailsEnabled: settings.thumbnailsEnabled,
      requestMeta: interactionModel.previewGallery?.remote ? async () => [] : fileManager.requestEntryMeta,
      thumbnails: dataPipeline.thumbnails,
      requestThumbnails: dataPipeline.requestThumbnails,
      setVisibleThumbnails: dataPipeline.setVisibleThumbnails,
      thumbnailResetKey: dataPipeline.thumbnailResetKey,
      handlePreviewSelect: interactionModel.handlePreviewSelect,
      closePreview: interactionModel.closePreviewIfOpen,
      smartTabJump: settings.smartTabJump,
      smartTabBlocked: dataPipeline.smartTabBlocked,
      handleOpenThumbCache: interactionModel.handleOpenThumbCache,
      handleClearThumbCache: interactionModel.handleClearThumbCache,
      conversionModalState: dataPipeline.conversionModalState,
      handleConversionDraftChange: dataPipeline.handleConversionDraftChange,
      handleStartConversion: dataPipeline.handleStartConversion,
      closeConversionModal: dataPipeline.closeConversionModal,
    },
  };
};
