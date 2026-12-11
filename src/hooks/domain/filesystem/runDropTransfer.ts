// Runs a resolved transfer and reports its progress and outcome to the UI.
import { transferEntries } from "@/api";
import {
  formatFailures,
  getParentPath,
  normalizeDropPath,
} from "@/lib";
import { bumpDirectoryChildVersions } from "@/modules";
import { recordMoveDestination } from "@/modules/recentMoveStore";
import type { PromptConfig } from "@/modules";
import type { FileJobRegistration } from "@/modules/transferStore";
import type { CopyReport, CreatedFolder } from "@/types/fs";
import type { UndoMoveEntry } from "./fileManagerUndo";
import {
  getTransferErrorMessage,
  isTransferCancelledError,
} from "@/lib/transferJobErrors";
import type { ResolvedDropTransferPlan } from "./dropTransferPlanning";

type PromptStoreLike = {
  showPrompt: (prompt: PromptConfig) => void;
};

export function showTransferResult(
  promptStore: PromptStoreLike,
  label: string,
  report: Pick<CopyReport, "status" | "failures" | "folderBackups">,
) {
  const backups = report.folderBackups ?? [];
  if (!report.failures.length && !backups.length) return;
  const messages = [formatFailures(report.failures)];
  if (backups.length) {
    const heading = backups.length === 1 ? "Original folder kept at" : "Original folders kept at";
    messages.push(`${heading}\n${backups.join("\n")}`);
  }
  promptStore.showPrompt({
    title: `${label} ${report.status}${report.status === "completed" && report.failures.length ? " with issues" : ""}`,
    content: messages.filter(Boolean).join("\n\n"),
    confirmLabel: "OK",
    cancelLabel: null,
  });
}

type RunDropTransferOptions = {
  plan: ResolvedDropTransferPlan;
  dropStage?: number;
  protectedFolder?: CreatedFolder;
  moveHistoryWorkspace?: string | null;
  promptStore: PromptStoreLike;
  currentPathKey: string;
  onRefresh?: () => void;
  onRecordMoveUndo?: (entries: UndoMoveEntry[]) => void;
  registerTransferJob: (input: { label: string; items: string[]; kind: "transfer" }) => FileJobRegistration;
};

const shouldRefreshTransferView = (
  plan: ResolvedDropTransferPlan,
  currentPathKey: string,
  includeSourceParents: boolean,
) => {
  const touchedCurrentDestination = plan.destinationKey === currentPathKey;
  const touchedCurrentSource =
    includeSourceParents &&
    plan.items.some((item) => {
      const parent = getParentPath(item.candidate.path) ?? "";
      return normalizeDropPath(parent) === currentPathKey;
    });

  return touchedCurrentDestination || touchedCurrentSource;
};

const bumpTransferDirectoryChildren = (
  plan: ResolvedDropTransferPlan,
  options: { includeSourceParents: boolean },
) => {
  const paths = [plan.destination];
  if (options.includeSourceParents) {
    plan.items.forEach((item) => {
      const parent = getParentPath(item.candidate.path);
      if (parent) {
        paths.push(parent);
      }
    });
  }
  bumpDirectoryChildVersions(paths);
};

export const runDropTransfer = async ({
  plan,
  dropStage,
  protectedFolder,
  moveHistoryWorkspace,
  promptStore,
  currentPathKey,
  onRefresh,
  onRecordMoveUndo,
  registerTransferJob,
}: RunDropTransferOptions) => {
  const hasMoves = plan.items.some(item => item.shouldMove);
  const hasCopies = plan.items.some(item => !item.shouldMove);
  const label = hasMoves && hasCopies ? "Transfer" : hasMoves ? "Move" : "Copy";
  const job = registerTransferJob({
    label,
    items: plan.items.map((item) => item.candidate.path),
    kind: "transfer",
  });

  try {
    // Conflict planning and execution must honor the same negotiated operation.
    const report = await transferEntries(
      plan.items.map((item) => item.candidate.path),
      plan.destination,
      {
        mode: plan.mode,
        reviewedOverwrites: plan.reviewedOverwrites,
        mergeFolders: plan.mergeFolders,
        skippedByPrompt: plan.skippedByPrompt,
        protectedFolder,
      },
      job.id,
      dropStage,
    );
    if (report.movedEntries.length > 0) {
      recordMoveDestination(moveHistoryWorkspace, plan.destination);
      onRecordMoveUndo?.(
        report.movedEntries.flatMap((entry) => entry.identity ? [{
          from: entry.sourcePath, to: entry.destinationPath, identity: entry.identity,
        }] : []),
      );
    }

    showTransferResult(promptStore, label, report);

    if (report.cancelled || report.published) {
      // A move can publish its copy and keep newly changed entries at the source.
      const includeSourceParents = report.cancelled || report.moved > 0 ||
        (report.failures.length > 0 && hasMoves);
      if (shouldRefreshTransferView(plan, currentPathKey, includeSourceParents)) {
        onRefresh?.();
      }
      bumpTransferDirectoryChildren(plan, { includeSourceParents });
    }
    return report;
  } catch (error) {
    if (isTransferCancelledError(error)) {
      if (shouldRefreshTransferView(plan, currentPathKey, true)) {
        onRefresh?.();
      }
      bumpTransferDirectoryChildren(plan, { includeSourceParents: true });
      return;
    }

    promptStore.showPrompt({
      title: "Transfer failed",
      content: getTransferErrorMessage(error, "Couldn't transfer the selected items."),
      confirmLabel: "OK",
      cancelLabel: null,
    });
  } finally {
    job.finish();
  }
};
