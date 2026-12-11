import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type UseSelectionOptions = {
  items: string[];
  resetKey: string;
  indexMap?: Map<string, number>;
};

export const useSelection = ({ items, resetKey, indexMap }: UseSelectionOptions) => {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const selectedRef = useRef<Set<string>>(new Set());
  const anchorPathRef = useRef<string | null>(null);
  // Shift keeps the anchor fixed while each arrow advances from the last target.
  const endpointRef = useRef<string | null>(null);
  const updateSelection = useCallback((next: Set<string>) => {
    const prev = selectedRef.current;
    if (prev.size === next.size) {
      let same = true;
      for (const path of prev) {
        if (!next.has(path)) {
          same = false;
          break;
        }
      }
      if (same) {
        return;
      }
    }
    selectedRef.current = next;
    setSelected(next);
  }, []);

  // Accept a precomputed index map when the caller already has one.
  const selectionIndexMap = useMemo(() => {
    if (indexMap) return indexMap;
    // Map item -> index without allocating a temporary array.
    const map = new Map<string, number>();
    items.forEach((path, index) => {
      map.set(path, index);
    });
    return map;
  }, [indexMap, items]);

  // Reset before a folder navigation can select an item in the new listing.
  useLayoutEffect(() => {
    if (selectedRef.current.size === 0 && !anchorPathRef.current) {
      return;
    }
    const next = new Set<string>();
    selectedRef.current = next;
    setSelected(next);
    anchorPathRef.current = null;
    endpointRef.current = null;
  }, [resetKey]);

  useEffect(() => {
    const current = selectedRef.current;
    // A refresh normally keeps the selection. Check just those paths in the
    // existing index, even when the folder contains thousands of other files.
    for (const path of current) {
      if (!selectionIndexMap.has(path)) {
        const remaining = items.filter((item) => current.has(item));
        updateSelection(new Set(remaining));
        break;
      }
    }
    if (endpointRef.current !== null && !selectionIndexMap.has(endpointRef.current)) {
      endpointRef.current = null;
    }
    if (anchorPathRef.current !== null && !selectionIndexMap.has(anchorPathRef.current)) {
      anchorPathRef.current = endpointRef.current ?? selectedRef.current.values().next().value ?? null;
    }
  }, [items, selectionIndexMap, updateSelection]);

  const clearSelection = useCallback(() => {
    const next = new Set<string>();
    selectedRef.current = next;
    setSelected(next);
    anchorPathRef.current = null;
    endpointRef.current = null;
  }, []);

  const selectItem = useCallback(
    (
      path: string,
      index: number,
      modifiers: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
    ) => {
      const isToggle = modifiers.ctrlKey || modifiers.metaKey || modifiers.altKey;
      const isRange = modifiers.shiftKey;
      const anchorPath = anchorPathRef.current;
      const anchorIndex = anchorPath ? selectionIndexMap.get(anchorPath) : undefined;
      const current = selectedRef.current;

      let next: Set<string>;
      if (isRange && anchorIndex != null) {
        const start = Math.min(anchorIndex, index);
        const end = Math.max(anchorIndex, index);
        const range = items.slice(start, end + 1);
        next = isToggle ? new Set(current) : new Set<string>();
        range.forEach((value) => next.add(value));
      } else if (isToggle) {
        next = new Set(current);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
      } else {
        next = new Set([path]);
      }
      updateSelection(next);

      endpointRef.current = path;
      if (!isRange || anchorIndex == null) anchorPathRef.current = path;
    },
    [items, selectionIndexMap, updateSelection],
  );

  const setSelection = useCallback(
    (paths: string[], anchor?: string) => {
      const next = new Set<string>();
      let last: string | null = null;
      paths.forEach((path) => {
        if (selectionIndexMap.has(path)) {
          next.add(path);
          last = path;
        }
      });
      updateSelection(next);
      anchorPathRef.current = anchor && next.has(anchor) ? anchor : last;
      endpointRef.current = anchorPathRef.current;
    },
    [selectionIndexMap, updateSelection],
  );

  const isSelected = useCallback((path: string) => selected.has(path), [selected]);
  const getAnchorPath = useCallback(() => anchorPathRef.current, []);
  const getSelectionIndex = useCallback(() => {
    const selected = selectedRef.current;
    const endpoint = endpointRef.current;
    if (endpoint !== null && selected.has(endpoint)) {
      const index = selectionIndexMap.get(endpoint);
      if (index != null) return index;
    }
    for (const path of selected) {
      const index = selectionIndexMap.get(path);
      if (index != null) return index;
    }
    return -1;
  }, [selectionIndexMap]);
  const getSelectionSnapshot = useCallback(() => selectedRef.current, []);

  // One object per selection change, so callers can depend on the whole selection.
  return useMemo(() => ({
    selected,
    isSelected,
    clearSelection,
    selectItem,
    setSelection,
    getAnchorPath,
    getSelectionIndex,
    getSelectionSnapshot,
  }), [clearSelection, getAnchorPath, getSelectionIndex, getSelectionSnapshot, isSelected, selectItem, selected, setSelection]);
};
