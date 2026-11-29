// Selection, keyboard movement, and selected-item details for indexed search.
//
// This hook is deliberately UI-adjacent: it owns refs used for keyboard
// scrolling, but keeps backend detail loading and open-path failures out of the
// render-only components.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";

import { openPath, statEntries } from "@/api";
import type {
  EntryMeta,
  IndexedDriveStatus,
  IndexedPathMatch,
} from "@/types";
import {
  normalizeDrivePathKey,
  normalizeIndexedPathKey,
  type IndexedSelection,
} from "./indexedSearchModalTypes";
import { useIndexedResultFocus } from "./useIndexedResultFocus";
import type { IndexedResultLookup } from "./indexedResultLookup";
import { updateIndexedCopySelection, type IndexedCopyModifiers, type IndexedCopySelection } from "./indexedCopySelection";

type UseIndexedSearchSelectionParams = {
  driveStatuses: IndexedDriveStatus[];
  open: boolean;
  visible: boolean;
  results: IndexedPathMatch[];
  resultIndexes: IndexedResultLookup;
  refreshedAnchorPath?: string;
  query: string;
  hasMore: boolean;
  loadMore: () => void;
  resultsViewportRef: RefObject<HTMLDivElement | null>;
  onOpenFolder: (path: string) => void;
};

const DETAIL_CACHE_LIMIT = 128;
const DETAIL_CACHE_TTL_MS = 5_000;

export const useIndexedSearchSelection = ({
  driveStatuses,
  open,
  visible,
  results,
  resultIndexes,
  refreshedAnchorPath,
  query,
  hasMore,
  loadMore,
  resultsViewportRef,
  onOpenFolder,
}: UseIndexedSearchSelectionParams) => {
  const { registerResultRow, revealResult } = useIndexedResultFocus(resultsViewportRef);
  const [selection, setSelection] = useState<IndexedSelection | null>(null);
  const [copySelection, setCopySelection] = useState<IndexedCopySelection | null>(null);
  const [selectedResultMeta, setSelectedResultMeta] = useState<EntryMeta | null>(null);
  const detailCache = useRef(new Map<string, { meta: EntryMeta; expires: number }>());
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const selectedResultIndex = selection?.kind === "result" ? resultIndexes.get(selection.path) ?? -1 : -1;
  const selectedResult = results[selectedResultIndex] ?? null;
  const copyPaths = useMemo(() => copySelection && new Set(
    [...copySelection.paths].filter((path) => resultIndexes.has(path)),
  ), [copySelection, resultIndexes]);

  useEffect(() => {
    setCopySelection(null);
  }, [open, query]);

  useEffect(() => {
    if (open) return;

    setSelection(null);
    setSelectedResultMeta(null);
    setSelectionError(null);
    detailCache.current.clear();
  }, [open]);

  useEffect(() => {
    if (!open) return;

    setSelection((current) => {
      if (current?.kind === "result") {
        if (resultIndexes.has(current.path)) return current;
        const pathKey = normalizeIndexedPathKey(current.path);
        const matchingResult = results.find(
          (result) => normalizeIndexedPathKey(result.path) === pathKey,
        );
        if (matchingResult) return { kind: "result", path: matchingResult.path };
      }

      if (current?.kind === "drive") {
        const matchingDrive = driveStatuses.find(
          (status) =>
            normalizeDrivePathKey(status.drivePath) === normalizeDrivePathKey(current.drivePath),
        );
        if (matchingDrive) {
          return current.drivePath === matchingDrive.drivePath
            ? current
            : { kind: "drive", drivePath: matchingDrive.drivePath };
        }
      }

      const anchorIndex = refreshedAnchorPath ? resultIndexes.get(refreshedAnchorPath) : undefined;
      const fallback = results[anchorIndex ?? 0];
      if (fallback) {
        return { kind: "result", path: fallback.path };
      }

      return null;
    });
  }, [driveStatuses, open, refreshedAnchorPath, resultIndexes, results]);

  const selectedResultPath = selectedResult?.path;

  useEffect(() => {
    // Gallery navigation keeps the selection current while the details panel is hidden.
    if (!visible) return;
    setSelectedResultMeta(null);
    setSelectionError(null);
    if (!selectedResultPath) {
      return;
    }

    let active = true;

    void statEntries([selectedResultPath])
      .then((entries) => {
        if (!active) return;
        const meta = entries.find(entry => entry.path === selectedResultPath) ?? null;
        if (meta) {
          const cache = detailCache.current;
          cache.delete(selectedResultPath);
          cache.set(selectedResultPath, { meta, expires: Date.now() + DETAIL_CACHE_TTL_MS });
          if (cache.size > DETAIL_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
        }
        setSelectedResultMeta(meta);
      })
      .catch((error) => {
        if (!active) return;
        setSelectionError(
          error instanceof Error ? error.message : "Unable to load file details.",
        );
      });

    return () => {
      active = false;
    };
  }, [selectedResultPath, visible]);

  const handleOpenSelectedResult = useCallback(async (result: IndexedPathMatch) => {
    setSelectionError(null);
    if (result.kind === "directory") {
      onOpenFolder(result.path);
      return;
    }
    try {
      await openPath(result.path);
    } catch (error) {
      setSelectionError(
        error instanceof Error ? error.message : "Unable to open the selected path.",
      );
    }
  }, [onOpenFolder]);

  const selectResult = useCallback((result: IndexedPathMatch) => {
    setSelectionError(null);
    setSelection((current) => current?.kind === "result" && current.path === result.path
      ? current : { kind: "result", path: result.path });
  }, []);

  const selectResultForCopy = useCallback((result: IndexedPathMatch, modifiers: IndexedCopyModifiers = {}) => {
    if (modifiers.range || modifiers.toggle) {
      setCopySelection((current) => updateIndexedCopySelection(
        current, result.path, selectedResultPath, results, resultIndexes, modifiers,
      ));
    } else {
      setCopySelection(null);
    }
    selectResult(result);
  }, [resultIndexes, results, selectResult, selectedResultPath]);

  const selectDrive = useCallback((drivePath: string) => {
    setCopySelection(null);
    setSelection({ kind: "drive", drivePath });
  }, []);

  const moveSelection = useCallback(
    (direction: 1 | -1, focusRow: boolean, range: boolean) => {
      if (results.length === 0) return;

      if (hasMore && direction > 0 && selectedResultIndex === results.length - 1) {
        loadMore();
        return;
      }
      if (hasMore && direction < 0 && selectedResultIndex === 0) return;

      const nextIndex =
        selectedResultIndex < 0
          ? direction > 0
            ? 0
            : results.length - 1
          : (selectedResultIndex + direction + results.length) % results.length;
      const nextResult = results[nextIndex];
      if (!nextResult) return;

      selectResultForCopy(nextResult, { range });
      revealResult(nextResult.path, nextIndex, focusRow);
    },
    [hasMore, loadMore, results, revealResult, selectedResultIndex, selectResultForCopy],
  );

  const focusSelectedResult = useCallback(() => {
    if (selectedResult) revealResult(selectedResult.path, selectedResultIndex, true);
  }, [revealResult, selectedResult, selectedResultIndex]);

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement | HTMLButtonElement>) => {
      if (event.nativeEvent.isComposing || event.altKey) return;
      const focusRow = event.currentTarget instanceof HTMLButtonElement;
      if (focusRow && (event.ctrlKey || event.metaKey) && event.key === " " && selectedResult) {
        event.preventDefault();
        if (!event.repeat) selectResultForCopy(selectedResult, { toggle: true });
        return;
      }
      if (event.ctrlKey || event.metaKey) return;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        moveSelection(
          event.key === "ArrowDown" ? 1 : -1,
          focusRow,
          focusRow && event.shiftKey,
        );
        return;
      }

      const resultToOpen = selectedResult ?? results[0];
      if (event.key === "Enter" && resultToOpen) {
        event.preventDefault();
        if (event.repeat) return;
        selectResult(resultToOpen);
        void handleOpenSelectedResult(resultToOpen);
      }
    },
    [handleOpenSelectedResult, moveSelection, results, selectedResult, selectResult, selectResultForCopy],
  );

  const selectedDrive =
    selection?.kind === "drive"
      ? driveStatuses.find(
          (status) =>
            normalizeDrivePathKey(status.drivePath) === normalizeDrivePathKey(selection.drivePath),
        ) ?? null
      : null;

  const cachedDetail = selectedResultPath ? detailCache.current.get(selectedResultPath) : undefined;

  return {
    handleOpenSelectedResult,
    handleSearchKeyDown,
    registerResultRow,
    focusSelectedResult,
    copyPaths,
    selectedDrive,
    selectedResult,
    selectedResultIndex,
    selectedResultMeta: selectedResultMeta?.path === selectedResultPath ? selectedResultMeta
      : cachedDetail && cachedDetail.expires > Date.now() ? cachedDetail.meta : null,
    selectionError,
    selectDrive,
    selectResult,
    selectResultForCopy,
  };
};
