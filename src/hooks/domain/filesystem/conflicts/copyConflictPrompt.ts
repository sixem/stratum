// Asks about each item whose name is already taken, before the backend starts copying.
// This keeps the native copy pass simple and lets the UI apply bulk decisions cleanly.
import type { PromptConfig } from "@/modules/promptStore";
import type { CopyConflictChoice } from "@/types";
import type { ItemConflict, PromptStoreLike } from "./types";

type CopyConflictDecision =
  | "overwrite"
  | "overwrite-all"
  | "skip"
  | "skip-all"
  | "cancel";

const buildCopyConflictMessage = (conflict: ItemConflict) => {
  if (conflict.destinationVersion === null) {
    return `Another selected item also targets ${conflict.destinationPath}.\nUse ${conflict.sourcePath} here?`;
  }
  if (!conflict.kind) return `Replace ${conflict.destinationPath} with ${conflict.sourcePath}?`;
  const targetKind = conflict.kind === "fileToDirectory" ? "folder" : "file";
  const sourceKind = conflict.kind === "directoryToFile" ? "folder" : "file";
  return `Replace the ${targetKind} at ${conflict.destinationPath} with the ${sourceKind} from ${conflict.sourcePath}?`;
};

const promptCopyConflictDecision = (
  promptStore: PromptStoreLike,
  conflict: ItemConflict,
  remaining: number,
  lastApprovedWins: boolean,
) => {
  return new Promise<CopyConflictDecision>((resolve) => {
    const actions: NonNullable<PromptConfig["actions"]> = [
      {
        label: "Skip",
        onClick: () => resolve("skip"),
        variant: "ghost",
      },
    ];

    if (remaining > 1) {
      actions.push(
        {
          label: "Skip all",
          onClick: () => resolve("skip-all"),
          variant: "ghost",
        },
        {
          label: "Overwrite all",
          onClick: () => resolve("overwrite-all"),
          variant: "ghost",
        },
      );
    }

    promptStore.showPrompt({
      title: "Item already exists",
      content: buildCopyConflictMessage(conflict) + (lastApprovedWins ? "\nOnly the last approved item for each name will transfer." : ""),
      confirmLabel: "Overwrite",
      cancelLabel: "Cancel",
      actions,
      onConfirm: () => resolve("overwrite"),
      onCancel: () => resolve("cancel"),
    });
  });
};

export const resolveCopyConflicts = async (
  conflicts: ItemConflict[],
  promptStore: PromptStoreLike,
  lastApprovedWins = false,
): Promise<CopyConflictChoice[] | null> => {
  const decisions: CopyConflictChoice[] = [];
  let applyToAll: "overwrite" | "skip" | undefined;

  for (let index = 0; index < conflicts.length; index += 1) {
    const conflict = conflicts[index];
    if (!conflict) continue;
    const decision: CopyConflictDecision =
      applyToAll ?? (await promptCopyConflictDecision(promptStore, conflict, conflicts.length - index, lastApprovedWins));
    if (decision === "cancel") return null;
    if (decision === "overwrite-all") applyToAll = "overwrite";
    if (decision === "skip-all") applyToAll = "skip";
    const { sourcePath, destinationPath, destinationVersion } = conflict;
    decisions.push(decision === "overwrite" || decision === "overwrite-all"
      ? { sourcePath, destinationPath, action: "overwrite", destinationVersion }
      : { sourcePath, destinationPath, action: "skip" });
  }

  return decisions;
};
