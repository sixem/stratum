// Virtualized grid view for file entries.
import { useCallback, useEffect, useMemo } from "react";
import { shallow } from "zustand/shallow";
import { useScrollToIndex } from "@/hooks";
import { useDeferredRemovals, useRemovalViewport } from "./fileView/useDeferredRemovals";
import { PendingRemoval } from "./fileView/PendingRemoval";
import { useLookupSnapshot } from "@/hooks/domain/metadata/useLookupSnapshot";
import { useThumbnailScope } from "@/hooks/domain/metadata/useThumbnailScope";
import { useSettingsStore } from "@/modules";
import { DEFAULT_FILE_ICON_KEY } from "@/constants/fileIcons";
import { getPaneSessionStore } from "@/modules/sessionStore";
import { getDefaultTabGridSize, readTabGridSize } from "@/modules/tabGridSize";
import { EmptyState } from "@/components/primitives/EmptyState";
import { EntryCard, ParentCard } from "./fileGrid/index";
import { ThumbViewport } from "./fileGrid/ThumbViewport";
import type { FileGridProps } from "./fileGrid/fileGrid.types";
import { useFileGridController } from "./fileGrid/useFileGridController";
import { useGridScrollAnchor } from "./fileGrid/useGridScrollAnchor";
import { useGridSelection } from "./fileGrid/useGridSelection";
import { useGridSizing } from "./fileGrid/useGridSizing";
import { useGridThumbRequests } from "./fileGrid/useGridThumbRequests";
import { useGridTooltip } from "./fileGrid/useGridTooltip";
import { useGridVirtual } from "./fileGrid/useGridVirtual";
import { useGridWheelSize } from "./fileGrid/useGridWheelSize";
import { useCutEntries } from "./fileView/useCutEntries";
import { VIEW_INSET } from "./fileView/constants";

const FileGrid = ({
  view,
  selection,
  navigation,
  rename,
  metadata,
  thumbs,
  grid,
  contextMenu,
  preview,
  dragDrop,
  creation,
}: FileGridProps) => {
  // The grid is where thumbnails and metadata are displayed, so it subscribes to
  // their sources here instead of having the app shell re-render on each batch.
  const thumbnails = useLookupSnapshot(thumbs.thumbnails);
  const entryMeta = useLookupSnapshot(metadata.entryMeta);
  const isCut = useCutEntries(view.remoteProfileId);
  const usePaneSession = getPaneSessionStore(grid.pane);
  const defaultTabGridSize = useSettingsStore(getDefaultTabGridSize);
  const [tabId, tabGridSize, splitLayout] = usePaneSession(state => {
    const tab = state.tabs.find(tab => tab.id === state.activeTabId);
    const layout = tab?.split ? tab.split.stacked ? "stacked" : "side-by-side" : undefined;
    return [state.activeTabId, readTabGridSize(tab, defaultTabGridSize), layout] as const;
  }, shallow);
  const {
    isDeletePending,
    isTransferPending,
    emptyMessage,
    emptyActions,
    resolvedIndexMap,
    handleCardSelect,
    handleCardOpen,
    handleCardOpenNewTab,
    handleEntryContextMenuDown,
    handleEntryContextMenu,
    handleParentContextMenu,
    handleParentSelect,
  } = useFileGridController({
    view,
    selection,
    navigation,
    contextMenu,
    creation,
  });

  const removals = useDeferredRemovals(view, thumbs.presenceEnabled ?? true);
  const viewItems = removals.rows;

  const {
    viewportRef,
    gridVars,
    gridStyle,
    viewportHeight,
    layoutReady,
    columnCount,
    columnWidth,
    columnGap,
    rowCount,
    rowHeight,
    contentHeight,
    gridMetaEnabled,
    isResizing,
  } = useGridSizing({
    gridSize: typeof tabGridSize === "string" ? tabGridSize : grid.gridSize,
    gridAutoColumns: typeof tabGridSize === "number" ? tabGridSize : grid.gridAutoColumns,
    gridGap: grid.gridGap,
    gridShowSize: grid.gridShowSize,
    gridShowExtension: grid.gridShowExtension,
    thumbnailFit: thumbs.thumbnailFit,
    resizeDeferred: grid.resizeDeferred,
    layoutKey: splitLayout,
    viewKey: view.viewKey,
    scrollRestoreKey: view.scrollRestoreKey,
    scrollRestoreTop: view.scrollRestoreTop,
    loading: view.loading,
    smoothScroll: view.smoothScroll,
    autoViewportWidth: grid.autoViewportWidth,
    onAutoViewportWidthChange: grid.onAutoViewportWidthChange,
    onGridColumnsChange: grid.onGridColumnsChange,
    viewItemsLength: viewItems.length,
  });
  useGridWheelSize(viewportRef, view.viewKey, usePaneSession, tabId);
  useRemovalViewport(removals, viewportRef, rowHeight, rowHeight - columnGap, columnCount);

  // Reposition before the virtual range reads the new scroll offset.
  useGridScrollAnchor({
    viewportRef,
    viewKey: view.viewKey,
    scrollRestoreKey: view.scrollRestoreKey,
    loading: view.loading,
    items: viewItems,
    columnCount,
    rowHeight,
    viewportHeight,
    contentHeight,
  });

  const applyScrollRequest = useScrollToIndex(viewportRef, {
    itemCount: viewItems.length,
    rowHeight: rowHeight - columnGap,
    rowGap: columnGap,
    insetTop: VIEW_INSET,
    itemsPerRow: columnCount,
    scrollRequest: removals.scrollRequest,
    scrollKey: view.viewKey,
    ready: !view.loading && layoutReady,
  });

  const { virtual, visibleItems, startIndex } = useGridVirtual({
    viewportRef,
    viewportHeight,
    viewKey: view.viewKey,
    columnCount,
    rowCount,
    rowHeight,
    viewItems,
    applyScrollRequest,
  });

  const onVisibleEntries = thumbs.onVisibleEntries;
  const liveVisible = useMemo(() => removals.pending ? visibleItems.filter(item => item.presence !== "pending-removal") : visibleItems, [visibleItems, removals.pending]);
  useEffect(() => {
    if (!onVisibleEntries) return;
    const first = virtual.visibleStartIndex * columnCount;
    const last = virtual.visibleEndIndex * columnCount;
    onVisibleEntries(viewItems.slice(first, last).flatMap(item =>
      item.type === "entry" && item.presence !== "pending-removal" ? [item.entry] : []));
  }, [columnCount, onVisibleEntries, viewItems, virtual.visibleStartIndex, virtual.visibleEndIndex]);

  const requestThumbs = useThumbnailScope(
    grid.pane, view.viewKey, thumbs.thumbnailsEnabled, thumbs.onRequestThumbs,
  );
  const {
    gridMetaByPath,
    thumbSource,
    folderThumbSource,
    fileIcons,
    executableIcons,
    interactionActive,
  } = useGridThumbRequests({
    pane: grid.pane,
    setVisibleThumbnails: thumbs.setVisibleThumbnails,
    viewportRef,
    viewKey: view.viewKey,
    visibleItems: liveVisible,
    isResizing,
    entryMeta,
    onRequestMeta: metadata.onRequestMeta,
    thumbnailsEnabled: thumbs.thumbnailsEnabled,
    thumbnails,
    onRequestThumbs: requestThumbs,
    thumbResetKey: thumbs.thumbResetKey,
    thumbnailAppIcons: thumbs.thumbnailAppIcons,
    lookupExecutableIcons: !view.remote,
    thumbnailFolders: thumbs.thumbnailFolders,
    thumbnailVideos: thumbs.thumbnailVideos,
    thumbnailSvgs: thumbs.thumbnailSvgs,
    loading: view.loading,
  });
  const handleThumbError = useCallback((path: string, failedUrl: string) => {
    if (!view.loading) requestThumbs([{ path, size: null, modified: null, failedUrl }]);
  }, [requestThumbs, view.loading]);
  useGridTooltip({
    viewportRef,
    entryByPath: view.entryByPath,
    entryMeta,
    disabled: interactionActive,
  });

  const { selectionBox, dragHandlers } = useGridSelection({
    viewportRef,
    selectedPaths: selection.selectedPaths,
    rows: viewItems,
    canSelectPath: (path) => !isDeletePending(path) && !isTransferPending(path),
    columnCount,
    columnWidth,
    rowHeight,
    columnGap,
    rowGap: grid.gridGap,
    onSetSelection: selection.onSetSelection,
    onClearSelection: selection.onClearSelection,
    onStartDragOut: dragDrop.onStartDragOut,
    loading: view.loading,
  });

  // During reflow, keep the old offset reachable until the new range is measured.
  const scrollHeight = Math.max(contentHeight, virtual.totalHeight);

  return (
    <div
      className="thumb-shell"
      data-tab-content="thumbs"
      {...dragHandlers}
      inert={view.loading}
      data-category-tint={thumbs.categoryTinting ? "true" : "false"}
      data-meta-hidden={gridMetaEnabled ? "false" : "true"}
    >
      <ThumbViewport
        viewportRef={viewportRef}
        gridVars={gridVars}
        contentHeight={scrollHeight}
        selectionBox={selectionBox}
        onContextMenu={contextMenu.onContextMenu}
        onContextMenuDown={contextMenu.onContextMenuDown}
        emptyState={view.entryByPath.size === 0 && !view.loading && !removals.pending ? (
          <div className="thumb-empty">
            <EmptyState
              title={emptyMessage.title}
              subtitle={emptyMessage.subtitle}
              actions={emptyActions}
            />
          </div>
        ) : null}
      >
        <div className="thumb-spacer" style={{ height: `${virtual.offsetTop}px` }} />
        <div className="thumb-grid" style={gridStyle}>
          {visibleItems.map((item, itemIndex) => {
            const index = startIndex + itemIndex;
            if (item.type === "parent") {
              const isDropTarget = dragDrop.dropTargetPath === item.path;
              const baseIndex = resolvedIndexMap.get(item.path) ?? index;
              return (
                <ParentCard remote={view.remote}
                  key={item.key}
                  path={item.path}
                  index={baseIndex}
                  dropTarget={isDropTarget}
                  showMeta={gridMetaEnabled}
                  onSelect={handleParentSelect}
                  onOpen={handleCardOpen}
                  onOpenNewTab={handleCardOpenNewTab}
                  onContextMenu={handleParentContextMenu}
                  onContextMenuDown={handleEntryContextMenuDown}
                />
              );
            }

            if (item.presence === "pending-removal") return <PendingRemoval key={item.key} name={item.entry.name} grid />;
            const isDropTarget = dragDrop.dropTargetPath === item.entry.path;
            const itemMeta = gridMetaByPath.get(item.entry.path);
            const baseIndex = resolvedIndexMap.get(item.entry.path) ?? index;
            const folderThumb = item.entry.isDir ? folderThumbSource.get(item.entry.path) : undefined;
            const thumbUrl = thumbs.externalPreview ? thumbs.externalPreview(item.entry) : thumbs.thumbnailsEnabled
              ? item.entry.isDir
                ? folderThumb?.url
                : thumbSource.get(item.entry.path)
              : undefined;
            const iconKey = itemMeta?.extension ?? DEFAULT_FILE_ICON_KEY;
            const typeIcon = thumbs.thumbnailAppIcons && !item.entry.isDir ? fileIcons.get(iconKey) : undefined;
            const appIconUrl = typeIcon === null && iconKey !== DEFAULT_FILE_ICON_KEY
              ? fileIcons.get(DEFAULT_FILE_ICON_KEY)
              : typeIcon;

            return (
              <EntryCard remote={view.remote}
                key={item.key}
                entry={item.entry}
                index={baseIndex}
                fileKind={itemMeta?.fileKind ?? "generic"}
                extension={itemMeta?.extension ?? null}
                sizeLabel={itemMeta ? itemMeta.sizeLabel : ""}
                thumbUrl={thumbUrl}
                thumbPath={item.entry.isDir ? folderThumb?.path : item.entry.path}
                onThumbError={handleThumbError}
                appIconUrl={appIconUrl}
                executableIconUrl={view.remote ? null : executableIcons.get(item.entry.path)}
                appIconsEnabled={thumbs.thumbnailAppIcons}
                disableTooltip={interactionActive}
                showSize={grid.gridShowSize}
                showExtension={grid.gridShowExtension}
                nameEllipsis={grid.gridNameEllipsis}
                hideExtension={grid.gridNameHideExtension}
                selected={selection.selectedPaths.has(item.entry.path)}
                isDeleting={isDeletePending(item.entry.path)}
                isCut={isCut(item.entry.path)}
                isTransferring={isTransferPending(item.entry.path)}
                dropTarget={isDropTarget}
                isRenaming={rename.renameTargetPath === item.entry.path}
                renameValue={rename.renameValue}
                onRenameChange={rename.onRenameChange}
                onRenameCommit={rename.onRenameCommit}
                onRenameCancel={rename.onRenameCancel}
                onSelect={handleCardSelect}
                onOpen={handleCardOpen}
                onOpenNewTab={handleCardOpenNewTab}
                onContextMenu={handleEntryContextMenu}
                onContextMenuDown={handleEntryContextMenuDown}
                onPreviewPress={preview.onEntryPreviewPress}
                onPreviewRelease={preview.onEntryPreviewRelease}
                presence={item.presence}
              />
            );
          })}
        </div>
      </ThumbViewport>
    </div>
  );
};

export default FileGrid;
