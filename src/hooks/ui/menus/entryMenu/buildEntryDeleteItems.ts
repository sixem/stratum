// Builds delete actions, including the optional confirmation prompt.

import { tabLabel } from "@/lib";
import type { PromptConfig } from "@/modules";
import type { ContextMenuItem } from "@/types";

type BuildEntryDeleteItemsOptions = {
  actionTargets: string[];
  hasTargets: boolean;
  confirmDelete: boolean;
  onDeleteEntries: (paths: string[]) => Promise<{ deleted: number } | null>;
  showPrompt: (prompt: PromptConfig) => void;
};

export const buildEntryDeleteItems = ({
  actionTargets,
  hasTargets,
  confirmDelete,
  onDeleteEntries,
  showPrompt,
}: BuildEntryDeleteItemsOptions): ContextMenuItem[] => [
  {
    id: "entry-delete",
    label: "Delete",
    icon: "delete",
    onSelect: () => {
      if (!hasTargets) return;

      const count = actionTargets.length;
      const label = count === 1 ? tabLabel(actionTargets[0] ?? "") : `${count} items`;
      const runDelete = () => {
        void onDeleteEntries(actionTargets);
      };

      if (!confirmDelete) {
        runDelete();
        return;
      }

      showPrompt({
        title: "Move to Recycle Bin?",
        content: `Move ${label} to the Recycle Bin? You can undo with Ctrl+Z.`,
        confirmLabel: "Move to Recycle Bin",
        confirmTone: "danger",
        cancelLabel: "Cancel",
        onConfirm: runDelete,
      });
    },
    disabled: !hasTargets,
  },
];
