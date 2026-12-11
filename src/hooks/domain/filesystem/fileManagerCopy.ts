// Handles copy, move, duplicate, and clipboard paste for the file manager.
import { useCallback, useRef } from "react";
import type { RefObject } from "react";
import { copyEntries, createTrackedFolder, finishFileCut, planCopyEntries, removeCreatedFolderIfEmpty } from "@/api";
import { folderPathKey, getParentPath, getPathName, normalizeDropPath, toMessage } from "@/lib";
import { refreshFileClipboard, usePromptStore, useTransferStore } from "@/modules";
import { captureMoveHistoryWorkspace } from "@/modules/recentMoveStore";
import type { UndoMoveEntry } from "./fileManagerUndo";
import type { CopyConflictChoice, CreatedFolder } from "@/types/fs";
import type { BeginFileActivity } from "./useFileActivity";
import { planDropTransfer, resolveDropTransferConflicts } from "./dropTransferPlanning";
import { runDropTransfer, showTransferResult } from "./runDropTransfer";
import { isInsideFolder, reviewConflicts } from "./conflicts/reviewConflicts";
import { activeCuts, readRemoteClipboard, withStagedClipboardFiles } from "@/modules/clipboardStore";
import { pasteRemoteClipboardToLocal } from "@/modules/remoteClipboard";
import {
  getTransferErrorMessage,
  isTransferCancelledError,
} from "@/lib/transferJobErrors";

const joinChild = (folder: string, name: string) =>
  /[\\/]$/.test(folder) ? folder + name : `${folder}\\${name}`;

type UseFileManagerCopyOptions = {
  beginFileActivity: BeginFileActivity;
  currentPathRef: RefObject<string>;
  copyInFlightRef: RefObject<boolean>;
  refreshAfterChange: () => Promise<void>;
  onRecordMoveUndo: (entries: UndoMoveEntry[], createdFolder?: CreatedFolder) => void;
  onDirectoryChildrenChanged?: (paths: string[]) => void;
  log?: (...args: unknown[]) => void;
};

export const useFileManagerCopy = ({
  beginFileActivity,
  currentPathRef,
  copyInFlightRef,
  refreshAfterChange,
  onRecordMoveUndo,
  onDirectoryChildrenChanged,
  log,
}: UseFileManagerCopyOptions) => {
  // Keep Undo guarded while copy or move requests are preparing or running.
  const activeCopyRequestCountRef = useRef(0);
  const registerTransferJob = useTransferStore((state) => state.registerFileJob);
  const trackRequest = useCallback(() => {
    activeCopyRequestCountRef.current++;
    copyInFlightRef.current = true;
    return () => {
      activeCopyRequestCountRef.current--;
      copyInFlightRef.current = activeCopyRequestCountRef.current > 0;
    };
  }, [copyInFlightRef]);

  // Shared copy pipeline for duplicate, paste and pane transfers.
  const runCopyOperation = useCallback(
    async (paths: string[], target: string, operationLabel: string) => {
      if (!target) return null;
      const unique = [...new Set(paths.filter(Boolean))];
      if (unique.length === 0) return null;
      log?.("%s entries: %d items -> %s", operationLabel, unique.length, target);
      const finishRequest = trackRequest();
      const promptStore = usePromptStore.getState();
      let job: ReturnType<typeof registerTransferJob> | null = null;
      const finishPreparing = beginFileActivity(`Preparing ${operationLabel.toLowerCase()} in ${target}`);
      try {
        const plan = await planCopyEntries(unique, target);
        // The plan already lists the conflicts inside every folder, so files in a
        // replaced or skipped folder simply leave the per-file review.
        const folders = plan.folders ?? [];
        const review = await reviewConflicts({
          folders,
          fileConflicts: (merged) => plan.conflicts.filter((conflict) =>
            !folders.some((folder) =>
              !merged.includes(folder.sourcePath) && isInsideFolder(conflict.sourcePath, folder.sourcePath))),
          promptStore,
        });
        if (!review) {
          return null;
        }
        const { folderChoices, fileDecisions } = review;
        const wholeFolders = folders.filter((folder) => folderChoices.get(folder.sourcePath) !== "merge");
        const decisions: CopyConflictChoice[] = [
          ...wholeFolders.map(({ sourcePath, destinationPath, destinationVersion }): CopyConflictChoice =>
            folderChoices.get(sourcePath) === "replace"
              ? { sourcePath, destinationPath, action: "overwrite", destinationVersion }
              : { sourcePath, destinationPath, action: "skip" }),
          ...fileDecisions,
        ];
        finishPreparing();
        job = registerTransferJob({
          label: operationLabel,
          items: unique,
          kind: "transfer",
        });
        const mergeFolders = folders.flatMap(({ sourcePath }) =>
          folderChoices.get(sourcePath) === "merge" ? [sourcePath] : []);
        const report = await copyEntries(
          unique,
          target,
          { decisions, work: plan.work, ...(mergeFolders.length ? { mergeFolders } : {}) },
          job.id,
        );
        showTransferResult(promptStore, operationLabel, report);
        // Copies keep their names, so skipped conflicts are the only items that did not land.
        const skipped = new Set(decisions.filter((choice) => choice.action === "skip").map((choice) => choice.sourcePath));
        const destinations = report.published
          ? unique.filter((path) => !skipped.has(path)).map((path) => joinChild(target, getPathName(path)))
          : [];
        if (report.published && currentPathRef.current === target) {
          await refreshAfterChange();
        }
        if (report.published) {
          onDirectoryChildrenChanged?.([target]);
        }
        return { ...report, destinations };
      } catch (error) {
        if (isTransferCancelledError(error)) {
          if (currentPathRef.current === target) {
            await refreshAfterChange();
          }
          return null;
        }
        const message = getTransferErrorMessage(
          error,
          `Couldn't ${operationLabel.toLowerCase()} the selected items.`,
        );
        promptStore.showPrompt({
          title: `${operationLabel} failed`,
          content: message,
          confirmLabel: "OK",
          cancelLabel: null,
        });
        return null;
      } finally {
        job?.finish();
        finishPreparing();
        finishRequest();
      }
    },
    [
      beginFileActivity,
      currentPathRef,
      log,
      onDirectoryChildrenChanged,
      registerTransferJob,
      refreshAfterChange,
      trackRequest,
    ],
  );

  const duplicateEntriesInView = useCallback(
    async (paths: string[], destination = currentPathRef.current) =>
      runCopyOperation(paths, destination, "Duplicate"),
    [currentPathRef, runCopyOperation],
  );

  const copyEntriesToFolder = useCallback(
    (paths: string[], destination: string) => runCopyOperation(paths, destination, "Copy"),
    [runCopyOperation],
  );

  // Clipboard moves and direct context-menu moves share conflict prompts, the
  // backend queue, last-used destinations, and the grouped Undo action.
  const runMoveOperation = useCallback(async (
    paths: string[],
    destination: string,
    moveHistoryWorkspace: string | null | undefined,
    finishPreparing: () => void,
    createdFolder?: CreatedFolder,
  ) => {
    const plan = planDropTransfer(paths, destination, "move");
    if (!plan) return;
    const prompts = usePromptStore.getState();
    const resolved = await resolveDropTransferConflicts(plan, prompts, Boolean(createdFolder));
    if (!resolved) return;
    finishPreparing();
    return runDropTransfer({
      plan: resolved,
      protectedFolder: createdFolder,
      moveHistoryWorkspace,
      promptStore: prompts,
      currentPathKey: normalizeDropPath(currentPathRef.current),
      onRefresh: refreshAfterChange,
      onRecordMoveUndo: (entries) => onRecordMoveUndo(entries, createdFolder),
      registerTransferJob,
    });
  }, [currentPathRef, onRecordMoveUndo, refreshAfterChange, registerTransferJob]);

  const moveEntriesInView = useCallback(async (paths: string[], destination: string) => {
    const moveHistoryWorkspace = captureMoveHistoryWorkspace();
    const finishRequest = trackRequest();
    const finishPreparing = beginFileActivity(`Preparing to move into ${destination}`);
    try {
      return await runMoveOperation(paths, destination, moveHistoryWorkspace, finishPreparing);
    } catch (error) {
      usePromptStore.getState().showPrompt({
        title: "Move failed",
        content: getTransferErrorMessage(error, "Couldn't move the selected items."),
        confirmLabel: "OK",
        cancelLabel: null,
      });
    } finally {
      finishPreparing();
      finishRequest();
    }
  }, [beginFileActivity, runMoveOperation, trackRequest]);

  const createFolderWithSelection = useCallback(async (
    paths: string[], parent: string, name: string, onCreated: () => void,
  ) => {
    const parentKey = folderPathKey(parent);
    if (!parentKey || !paths.length || paths.some((path) =>
      folderPathKey(getParentPath(path) ?? "") !== parentKey)) {
      throw new Error("Choose items in the same folder with paths that Stratum can move.");
    }
    const finishRequest = trackRequest();
    const finishPreparing = beginFileActivity(`Creating ${name}`);
    const workspace = captureMoveHistoryWorkspace();
    try {
      const folder = await createTrackedFolder(parent, name);
      onCreated();
      const report = await runMoveOperation(paths, folder.path, workspace, finishPreparing, folder);
      if (report?.published) return folder.path;
      try {
        await removeCreatedFolderIfEmpty(folder);
      } catch (error) {
        const prompts = usePromptStore.getState();
        if (!prompts.prompt) {
          prompts.showPrompt({
            title: "Couldn't remove the empty folder",
            content: toMessage(error, "The folder was left in place."),
            confirmLabel: "OK", cancelLabel: null,
          });
        }
      }
      onDirectoryChildrenChanged?.([parent]);
      if (folderPathKey(currentPathRef.current) === parentKey) void refreshAfterChange();
      return null;
    } finally {
      finishPreparing();
      finishRequest();
    }
  }, [beginFileActivity, currentPathRef, onDirectoryChildrenChanged, refreshAfterChange, runMoveOperation, trackRequest]);

  // Files without paths (a phone in File Transfer mode, for example) are read
  // into a temporary stage and copied from there. They can only be copied, so
  // an Explorer Cut of such files pastes as a copy and leaves the source alone.
  const pasteStagedClipboardFiles = useCallback(
    (target: string, finishPreparing: () => void) =>
      withStagedClipboardFiles(async (paths, stage) => {
        const plan = planDropTransfer(paths, target, "copy");
        if (!plan) return [];
        const prompts = usePromptStore.getState();
        const resolved = await resolveDropTransferConflicts(plan, prompts);
        if (!resolved) return [];
        finishPreparing();
        const report = await runDropTransfer({
          plan: resolved,
          dropStage: stage,
          promptStore: prompts,
          currentPathKey: normalizeDropPath(currentPathRef.current),
          onRefresh: refreshAfterChange,
          registerTransferJob,
        });
        return report?.published ? resolved.items.map((item) => item.destination) : [];
      }),
    [currentPathRef, refreshAfterChange, registerTransferJob],
  );

  // Resolves to the pasted items' new paths so the view can select them.
  const pasteEntriesInView = useCallback(
    async (destination?: string): Promise<string[]> => {
      const target = destination ?? currentPathRef.current;
      if (!target) return [];
      const prompts = usePromptStore.getState();
      const moveHistoryWorkspace = captureMoveHistoryWorkspace();
      let cutSequence: number | undefined;
      let finishRequest: (() => void) | undefined;
      let moved = false;
      const finishPreparing = beginFileActivity(`Preparing to paste into ${target}`);
      try {
        const remote = await readRemoteClipboard();
        if (remote) { await pasteRemoteClipboardToLocal(target, remote); return []; }
        const clipboard = await refreshFileClipboard();
        if (!clipboard.paths.length) {
          if (!clipboard.virtualFiles) return [];
          finishPreparing();
          const finishReading = beginFileActivity(`Reading copied files for ${target}`);
          finishRequest = trackRequest();
          try {
            return (await pasteStagedClipboardFiles(target, finishReading)) ?? [];
          } finally {
            finishReading();
          }
        }
        if (clipboard.mode === "copy") return (await copyEntriesToFolder(clipboard.paths, target))?.destinations ?? [];
        if (activeCuts.has(clipboard.sequence)) return [];
        cutSequence = clipboard.sequence;
        activeCuts.add(cutSequence);
        finishRequest = trackRequest();
        const report = await runMoveOperation(clipboard.paths, target, moveHistoryWorkspace, finishPreparing);
        if (report?.movedEntries.length) {
          moved = true;
          await finishFileCut(cutSequence, report.movedEntries.map((entry) => entry.sourcePath));
          await refreshFileClipboard();
        }
        return report?.movedEntries.map((entry) => entry.destinationPath) ?? [];
      } catch (error) {
        prompts.showPrompt({
          title: moved ? "Couldn't update the cut selection" : "Paste failed",
          content: getTransferErrorMessage(error, "Windows could not access the file clipboard."),
          confirmLabel: "OK",
          cancelLabel: null,
        });
        return [];
      } finally {
        finishPreparing();
        if (cutSequence !== undefined) activeCuts.delete(cutSequence);
        finishRequest?.();
      }
    },
    [beginFileActivity, copyEntriesToFolder, currentPathRef, pasteStagedClipboardFiles, runMoveOperation, trackRequest],
  );

  return {
    copyEntriesToFolder,
    duplicateEntriesInView,
    moveEntriesInView,
    createFolderWithSelection,
    pasteEntriesInView,
  };
};
