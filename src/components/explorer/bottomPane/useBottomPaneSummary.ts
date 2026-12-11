// Reports the bottom pane's folder, item count, selection and load state to
// the status bar, which shows whichever pane is active.
import { useLayoutEffect, useMemo } from "react";
import { useDriveInfo } from "@/hooks/domain/filesystem/useDriveInfo";
import { useCountLabel, type SelectionStatus } from "@/hooks/domain/metadata/useStatusLabels";
import { folderPathKey } from "@/lib";
import type { DriveInfo } from "@/types";
import type { useBottomFolder } from "./useBottomFolder";

export type PaneSummary = {
  path: string;
  countLabel: string;
  // The status bar labels this selection itself; null hides the label.
  selection: SelectionStatus | null;
  loadingPath: string | null;
  failedPath: string | null;
};

type Options = {
  folder: ReturnType<typeof useBottomFolder>;
  drives: string[];
  driveInfo: DriveInfo[];
  // Remote, phone and terminal tabs report no folder load state.
  hasFolderListing: boolean;
  onSummary: (summary: PaneSummary) => void;
};

export const useBottomPaneSummary = ({ folder, drives, driveInfo, hasFolderListing, onSummary }: Options) => {
  const { dir, meta, tabs, selection } = folder;
  const path = dir.currentPath;
  const { currentDriveInfo } = useDriveInfo({ currentPath: path, drives, driveInfo });
  const countLabel = useCountLabel({
    isFiltered: !!tabs.searchValue.trim(), visibleCount: dir.entries.length, totalCount: dir.totalCount,
    unsupportedNameCount: dir.unsupportedNameCount,
    currentDriveInfo,
  });
  const mapVisible = !!tabs.activeTab?.mapVisit;
  const selectionStatus = useMemo<SelectionStatus | null>(
    () => mapVisible ? null : { selected: selection.selected, entryMeta: meta.entryMeta },
    [mapVisible, meta.entryMeta, selection.selected],
  );
  useLayoutEffect(() => {
    onSummary({ path, countLabel, selection: selectionStatus, loadingPath: hasFolderListing ? dir.loadingPath : null,
      failedPath: hasFolderListing && dir.failedPath && folderPathKey(dir.failedPath) === folderPathKey(tabs.displayPath)
        ? dir.failedPath : null });
  }, [onSummary, path, countLabel, selectionStatus, hasFolderListing, dir.loadingPath, dir.failedPath, tabs.displayPath]);
};
