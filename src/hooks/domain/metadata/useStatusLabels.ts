// Formats status bar labels from current counts and selection metadata.
import { useMemo } from "react";
import { formatBytes, formatCount, formatPercent } from "@/lib";
import { staticLookupSource } from "@/lib/lookupStore";
import type { DriveInfo, EntryMetaLookup, EntryMetaSource } from "@/types";
import { useLookupSnapshot } from "./useLookupSnapshot";

type UseCountLabelOptions = {
  isFiltered: boolean;
  visibleCount: number;
  totalCount: number;
  unsupportedNameCount?: number;
  currentDriveInfo?: DriveInfo;
};

type UseStatusLabelsOptions = UseCountLabelOptions & {
  selected: Set<string>;
  entryMeta: EntryMetaLookup;
};

// What the status bar needs to label a pane's selection. The metadata source is
// read inside the status bar, so size updates re-render only the status bar.
export type SelectionStatus = {
  selected: Set<string>;
  entryMeta: EntryMetaSource;
};

export const useCountLabel = ({
  isFiltered,
  visibleCount,
  totalCount,
  unsupportedNameCount = 0,
  currentDriveInfo,
}: UseCountLabelOptions) =>
  useMemo(() => {
    const items = isFiltered
      ? `${formatCount(visibleCount)} of ${formatCount(totalCount)} items`
      : `${formatCount(totalCount)} items`;
    const base = unsupportedNameCount
      ? `${items} · ${formatCount(unsupportedNameCount)} hidden (unsupported filename)`
      : items;
    const free = currentDriveInfo?.free ?? null;
    const total = currentDriveInfo?.total ?? null;
    if (free == null) return base;
    // The percentage is the free share of the drive, so it sits next to "free".
    const percent = total != null ? formatPercent(free, total) : null;
    return `${base} · ${formatBytes(free)} free${percent ? ` (${percent})` : ""}`;
  }, [currentDriveInfo, isFiltered, totalCount, unsupportedNameCount, visibleCount]);

export const useSelectionLabel = (selected: Set<string>, entryMeta: EntryMetaLookup) =>
  useMemo(() => {
    const selectedCount = selected.size;
    if (!selectedCount) return "";
    let totalBytes = 0;
    let hasUnknown = false;

    selected.forEach((path) => {
      const meta = entryMeta.get(path);
      if (!meta || meta.size == null) {
        hasUnknown = true;
        return;
      }
      totalBytes += meta.size;
    });

    const countText = `${formatCount(selectedCount)} selected`;
    if (hasUnknown) {
      return countText;
    }
    // Sizes under 1 KB are already exact, so the byte count would only repeat them.
    if (totalBytes < 1024) return `${countText}: ${formatBytes(totalBytes)}`;
    return `${countText}: ${formatBytes(totalBytes)} (${totalBytes.toLocaleString()} bytes)`;
  }, [entryMeta, selected]);

const NO_SELECTION: Set<string> = new Set();
const NO_ENTRY_META = staticLookupSource<EntryMetaLookup>(new Map());

// Subscribes to the selection's metadata source; pass null when nothing should show.
export const useSelectionStatusLabel = (status: SelectionStatus | null) => {
  const entryMeta = useLookupSnapshot(status?.entryMeta ?? NO_ENTRY_META);
  return useSelectionLabel(status?.selected ?? NO_SELECTION, entryMeta);
};

export const useStatusLabels = ({ selected, entryMeta, ...counts }: UseStatusLabelsOptions) => {
  const countLabel = useCountLabel(counts);
  const selectionLabel = useSelectionLabel(selected, entryMeta);
  return { countLabel, selectionLabel };
};
