// Translates the shell data + interaction models into the render-facing slices
// consumed by AppContent, status UI, and overlay builders.
import { useStatusLabels } from "@/hooks/domain/metadata";
import { usePendingFilePaths } from "@/modules/transferStore";
import type { FileEntry } from "@/types";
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
  const { countLabel, selectionLabel } = useStatusLabels({
    isFiltered: dataPipeline.isFiltered,
    visibleCount: dataPipeline.visibleCount,
    totalCount: dataPipeline.resolvedTotalCount,
    unsupportedNameCount: resolvedView.unsupportedNameCount,
    currentDriveInfo: dataPipeline.currentDriveInfo,
    selected: interactionModel.selected,
    entryMeta: fileManager.entryMeta,
  });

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
        selectionLabel: resolvedView.showLander || resolvedView.activeTab?.mapVisit ? "" : selectionLabel,
      },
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
      previewMeta: interactionModel.previewMeta,
      galleryItems: interactionModel.previewGallery?.items ?? EMPTY_GALLERY,
      remotePreview: interactionModel.previewGallery?.remote,
      galleryOrigin: interactionModel.previewGallery?.origin,
      entryMeta: interactionModel.previewGallery?.remote ? interactionModel.previewGallery.entryByPath : fileManager.entryMeta,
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
