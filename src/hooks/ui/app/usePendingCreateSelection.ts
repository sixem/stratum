// Tracks newly created or pasted entries so they can be selected once they appear in view.
import { useCallback, useEffect, useState } from "react";
import { folderPathKey } from "@/lib";

type PendingSelection = {
  paths: string[];
  viewKey: string;
};

type UsePendingCreateSelectionOptions = {
  viewKey: string;
  viewPathKey: string;
  viewLoading: boolean;
  indexMap: Map<string, number>;
  onSelectionChange: (paths: string[], anchor?: string) => void;
  onScrollToIndex: (index: number) => void;
};

export const usePendingCreateSelection = ({
  viewKey,
  viewPathKey,
  viewLoading,
  indexMap,
  onSelectionChange,
  onScrollToIndex,
}: UsePendingCreateSelectionOptions) => {
  const [pendingCreateSelection, setPendingCreateSelection] =
    useState<PendingSelection | null>(null);

  // Select and scroll to freshly created entries once the view updates.
  const queueCreateSelection = useCallback(
    (created: string | string[], parentPath: string) => {
      const parentKey = folderPathKey(parentPath);
      const paths = typeof created === "string" ? [created] : created;
      if (!parentKey || parentKey !== viewPathKey || paths.length === 0) return;
      setPendingCreateSelection({ paths, viewKey });
    },
    [viewKey, viewPathKey],
  );

  useEffect(() => {
    if (!pendingCreateSelection) return;
    if (pendingCreateSelection.viewKey !== viewKey) {
      setPendingCreateSelection(null);
      return;
    }
    if (viewLoading) return;
    // Wait for the first item; later ones may still be arriving from the watcher.
    const present = pendingCreateSelection.paths.filter((path) => indexMap.has(path));
    if (present.length === 0) return;
    const anchor = present[0];
    onSelectionChange(present, anchor);
    onScrollToIndex(indexMap.get(anchor)!);
    setPendingCreateSelection(null);
  }, [
    indexMap,
    onScrollToIndex,
    onSelectionChange,
    pendingCreateSelection,
    viewKey,
    viewLoading,
  ]);

  return { queueCreateSelection };
};
