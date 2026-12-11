// Reviews the conflicts of one paste or drop. Folders landing on same-named
// folders first choose Merge, Replace or Skip as a whole. Only then are files
// reviewed one at a time, so a merged folder can bring its own clashing files
// into that review while a replaced or skipped folder brings none.
import type { CopyConflictChoice } from "@/types";
import { resolveCopyConflicts } from "./copyConflictPrompt";
import { resolveFolderConflicts } from "./folderConflictPrompt";
import type { FolderConflict, FolderConflictChoice, ItemConflict, PromptStoreLike } from "./types";

export type ConflictReview = {
  // One choice for each folder conflict, keyed by its source path.
  folderChoices: Map<string, FolderConflictChoice>;
  // One decision for each conflict that fileConflicts returned.
  fileDecisions: CopyConflictChoice[];
};

type ConflictReviewRequest = {
  folders: FolderConflict[];
  // The item conflicts to review once the folder choices are known, given the
  // folder sources the user chose to merge.
  fileConflicts: (merged: string[]) => ItemConflict[] | Promise<ItemConflict[]>;
  promptStore: PromptStoreLike;
  // Shown when several approved items target one name and only the last one lands.
  lastApprovedWins?: boolean;
};

// Resolves to null when the user cancels either review.
export const reviewConflicts = async ({
  folders,
  fileConflicts,
  promptStore,
  lastApprovedWins = false,
}: ConflictReviewRequest): Promise<ConflictReview | null> => {
  const folderChoices = folders.length
    ? await resolveFolderConflicts(folders, promptStore)
    : new Map<string, FolderConflictChoice>();
  if (!folderChoices) return null;
  const merged = [...folderChoices].flatMap(([source, choice]) => choice === "merge" ? [source] : []);
  const fileDecisions = await resolveCopyConflicts(await fileConflicts(merged), promptStore, lastApprovedWins);
  return fileDecisions ? { folderChoices, fileDecisions } : null;
};

// Whether a planned conflict sits inside a selected folder. The planner builds
// nested paths from the selected path itself, so the prefix matches exactly.
export const isInsideFolder = (path: string, folder: string) =>
  path.startsWith(folder) && /[\\/]/.test(path[folder.length] ?? "");
