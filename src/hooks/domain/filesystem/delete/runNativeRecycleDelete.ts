// Handles the native Windows recycle-bin delete path and its permanent-delete fallback.
import {
  isManagedJobCancelledError,
} from "@/hooks/domain/filesystem/transferJobErrors";
import { formatFailures } from "@/lib/failures";
import {
  buildDeleteReport,
  promptPermanentDeleteFallback,
  showDeleteError,
  showDeleteIssues,
} from "./fileManagerDeleteShared";
import type {
  DeleteFlowContext,
  ManagedDeleteOperations,
} from "./fileManagerDelete.types";

type RunNativeRecycleDeleteOptions = {
  paths: string[];
  operations: ManagedDeleteOperations;
  context: DeleteFlowContext;
};

export const runNativeRecycleDelete = async ({
  paths,
  operations,
  context,
}: RunNativeRecycleDeleteOptions) => {
  let report = null;

  try {
    report = await operations.runManagedTrashEntries(paths);
  } catch (error) {
    if (isManagedJobCancelledError(error)) {
      return null;
    }
    showDeleteError(
      context.promptStore,
      error,
      "Couldn't delete the selected items.",
    );
    return null;
  }

  if (report.recycleUndoReceipt) {
    context.pushUndo({
      type: "recycle",
      receiptId: report.recycleUndoReceipt,
    });
  }
  if (report.deleted > 0) {
    await context.refreshAfterChange();
  }
  if (report.cancelled) {
    return buildDeleteReport(
      report.deleted,
      report.skipped,
      true,
      report.failures,
    );
  }

  const remainingPaths = report.failedPaths.filter(path => report.fallbackIdentities?.[path]);
  if (remainingPaths.length > 0) {
    const reasons: string[] = [];
    if (report.failures.length > 0) {
      reasons.push(
        `Recycle Bin unavailable for some items:\n${formatFailures(report.failures)}`,
      );
    }
    if (reasons.length === 0) {
      reasons.push("Some items could not be moved to the Recycle Bin.");
    }
    if (remainingPaths.length !== report.failedPaths.length) {
      reasons.push(`Eligible for permanent deletion:\n${formatFailures(remainingPaths)}`);
    }

    return promptPermanentDeleteFallback({
      promptStore: context.promptStore,
      title: "Couldn't move items to Recycle Bin",
      reasons,
      remainingPaths,
      onConfirm: async () => {
        try {
          const hardReport = await operations.runManagedDeleteEntries(
            remainingPaths, report.fallbackIdentities,
          );
          if (hardReport.deleted > 0) {
            await context.refreshAfterChange();
          }
          showDeleteIssues(context.promptStore, hardReport.cancelled ? [] : hardReport.failures);
          return buildDeleteReport(
            report.deleted + hardReport.deleted,
            report.skipped + hardReport.skipped,
            hardReport.cancelled,
            [...report.failures, ...hardReport.failures],
          );
        } catch (error) {
          if (isManagedJobCancelledError(error)) {
            return buildDeleteReport(
              report.deleted,
              report.skipped,
              true,
              report.failures,
            );
          }
          showDeleteError(
            context.promptStore,
            error,
            "Couldn't delete the selected items.",
          );
          return buildDeleteReport(
            report.deleted,
            report.skipped,
            false,
            report.failures,
          );
        }
      },
      onCancel: () =>
        buildDeleteReport(report.deleted, report.skipped, false, report.failures),
    });
  }

  showDeleteIssues(context.promptStore, report.failures);
  return buildDeleteReport(report.deleted, report.skipped, false, report.failures);
};
