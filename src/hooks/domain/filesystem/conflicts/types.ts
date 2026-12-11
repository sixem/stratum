// Shared shapes for reviewing name conflicts before a copy, move or drop starts.
import type { PromptConfig } from "@/modules/promptStore";
import type { CopyConflict } from "@/types";

export type PromptStoreLike = {
  showPrompt: (prompt: PromptConfig) => void;
};

// A file or folder conflict. Conflicts found by the frontend do not know the kinds involved.
export type ItemConflict = Omit<CopyConflict, "kind"> & { kind?: CopyConflict["kind"] };

// A folder landing on an existing folder of the same name.
export type FolderConflict = { sourcePath: string; destinationPath: string };
export type FolderConflictChoice = "merge" | "replace" | "skip";
