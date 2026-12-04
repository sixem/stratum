// Manages rename state and commit logic for single + bulk renames.
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { EntryContextTarget, FileEntry, RenameCommitReason } from "@/types";
import { getRenameInputValue, getSelectionTargets, resolveRenameInput } from "@/lib";
import type { RenameRequest } from "@/hooks/domain/filesystem/fileManager.types";
import { useBatchRenameStore } from "@/modules/batchRenameStore";
import { setRenameError } from "@/modules/renameErrorStore";

type UseAppRenameFlowOptions = {
  viewVisit: RefObject<boolean>;
  entryByPath: Map<string, FileEntry>;
  indexMap: Map<string, number>;
  selected: Set<string>;
  viewParentPath: string | null;
  gridNameHideExtension: boolean;
  renameEntry: (path: string, nextName: string, options: Pick<RenameRequest, "updateFolderLocations">) => Promise<string | null | undefined>;
  renameEntries: (
    renames: RenameRequest[],
  ) => Promise<{ renamed: Map<string, string> } | null | undefined>;
  setSelection: (paths: string[], anchor?: string) => void;
};

type RenameSelection = {
  paths: string[];
  anchor: string;
  visit: RefObject<boolean>;
};

export const useAppRenameFlow = ({
  viewVisit,
  entryByPath,
  indexMap,
  selected,
  viewParentPath,
  gridNameHideExtension,
  renameEntry,
  renameEntries,
  setSelection,
}: UseAppRenameFlowOptions) => {
  const [renameTarget, setRenameTarget] = useState<(EntryContextTarget & { initialValue: string }) | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameSelection, setRenameSelection] = useState<RenameSelection | null>(null);
  const renameCommitRef = useRef(false);

  // Restore selection against the refreshed listing, including any active filter.
  useEffect(() => {
    if (!renameSelection) return;
    if (renameSelection.visit === viewVisit && viewVisit.current) {
      setSelection(renameSelection.paths, renameSelection.anchor);
    }
    setRenameSelection(null);
  }, [renameSelection, setSelection, viewVisit]);

  const handleRenameCancel = useCallback(() => {
    setRenameError(null);
    setRenameTarget(null);
    setRenameValue("");
  }, []);
  const changeRenameValue = useCallback((value: string) => {
    setRenameError(null);
    setRenameValue(value);
  }, []);

  const beginInlineRename = useCallback((target: EntryContextTarget) => {
    const initialValue = getRenameInputValue(target, gridNameHideExtension);
    setRenameTarget({ ...target, initialValue });
    setRenameValue(initialValue);
  }, [gridNameHideExtension]);

  const tryStartBatchRename = useCallback((target: EntryContextTarget) => {
    if (!selected.has(target.path) || selected.size < 2) return false;
    // Use the visible sort order and hold a snapshot while the dialog is open.
    const ordered = getSelectionTargets(selected, viewParentPath)
      .sort((left, right) => (
        (indexMap.get(left) ?? indexMap.size) - (indexMap.get(right) ?? indexMap.size)
      ));
    const items = ordered.flatMap((path) => {
      const entry = entryByPath.get(path);
      return entry ? [{ path, name: entry.name, isDir: entry.isDir }] : [];
    });
    if (items.length < 2) return false;
    useBatchRenameStore.getState().open({
      items,
      onApply: async (requests) => {
        if (!viewVisit.current) throw new Error("The original folder is no longer open in this pane.");
        if (renameCommitRef.current) throw new Error("Another rename is already in progress.");
        renameCommitRef.current = true;
        try {
          const result = await renameEntries(requests.map(request => ({
            ...request, updateFolderLocations: entryByPath.get(request.path)?.isDir,
          })));
          if (!result) throw new Error("Another rename is already in progress.");
          if (result.renamed.size && viewVisit.current) {
            setRenameSelection({
              paths: items.map(({ path }) => result.renamed.get(path) ?? path),
              anchor: result.renamed.get(target.path) ?? target.path,
              visit: viewVisit,
            });
          }
        } finally {
          renameCommitRef.current = false;
        }
      },
    });
    return true;
  }, [entryByPath, indexMap, renameEntries, selected, viewParentPath, viewVisit]);

  const handleRenameCommit = useCallback(
    (reason: RenameCommitReason = "enter") => {
      if (!renameTarget) return;
      if (renameCommitRef.current) return;
      const nextName = resolveRenameInput(renameValue, renameTarget);
      // A name taken by a sibling keeps the field open, as in Explorer. A case-only change is allowed.
      const lower = nextName?.toLocaleLowerCase();
      if (lower && [...entryByPath.values()].some(entry => entry.path !== renameTarget.path && entry.name.toLocaleLowerCase() === lower)) {
        setRenameError(`"${nextName}" already exists here. Choose another name.`);
        return;
      }
      handleRenameCancel();
      if (nextName === null) return;
      const shouldSelect = reason === "enter";
      renameCommitRef.current = true;
      void renameEntry(renameTarget.path, nextName, { updateFolderLocations: renameTarget.isDir })
        .then((nextPath) => {
          if (!nextPath || !shouldSelect || !viewVisit.current) return;
          setRenameSelection({ paths: [nextPath], anchor: nextPath, visit: viewVisit });
        })
        .finally(() => {
          renameCommitRef.current = false;
        });
    },
    [
      entryByPath,
      handleRenameCancel,
      renameEntry,
      renameTarget,
      renameValue,
      viewVisit,
    ],
  );

  return {
    renameTarget,
    renameValue,
    beginInlineRename,
    setRenameValue: changeRenameValue,
    handleRenameCommit,
    handleRenameCancel,
    tryStartBatchRename,
  };
};
