// Asks what to do with each incoming folder whose name is already a folder at
// the destination. Merge is the default; files that clash inside a merged
// folder are reviewed afterwards, one at a time, before anything is moved.
import type { PromptConfig } from "@/modules/promptStore";

type PromptStoreLike = {
  showPrompt: (prompt: PromptConfig) => void;
};

export type FolderConflict = { sourcePath: string; destinationPath: string };
export type FolderConflictChoice = "merge" | "replace" | "skip";

type FolderAnswer = { choice: FolderConflictChoice; forAll: boolean };

const promptFolderConflict = (promptStore: PromptStoreLike, conflict: FolderConflict, others: number) =>
  new Promise<FolderAnswer | null>((resolve) => {
    let forAll = false;
    const answer = (choice: FolderConflictChoice) => () => resolve({ choice, forAll });
    promptStore.showPrompt({
      title: "Folder already exists",
      content: (
        <>
          {`${conflict.destinationPath} already exists.\nMerge ${conflict.sourcePath} into it? ` +
            "You'll be asked about any files that already exist.\n" +
            "Replace keeps the existing folder as a backup."}
          {others > 0 ? (
            <label className="prompt-apply-all">
              <input type="checkbox" onChange={(event) => { forAll = event.currentTarget.checked; }} />
              {`Do this for the next ${others === 1 ? "folder" : `${others} folders`}`}
            </label>
          ) : null}
        </>
      ),
      confirmLabel: "Merge",
      cancelLabel: "Cancel",
      actions: [
        { label: "Skip", onClick: answer("skip"), variant: "ghost" },
        { label: "Replace", onClick: answer("replace"), variant: "ghost" },
      ],
      onConfirm: answer("merge"),
      onCancel: () => resolve(null),
    });
  });

// Resolves to a choice for every source path, or null when the user cancels.
export const resolveFolderConflicts = async (
  conflicts: FolderConflict[],
  promptStore: PromptStoreLike,
): Promise<Map<string, FolderConflictChoice> | null> => {
  const choices = new Map<string, FolderConflictChoice>();
  let applyToAll: FolderConflictChoice | undefined;
  for (const [index, conflict] of conflicts.entries()) {
    if (!applyToAll) {
      const answer = await promptFolderConflict(promptStore, conflict, conflicts.length - index - 1);
      if (!answer) return null;
      if (answer.forAll) applyToAll = answer.choice;
      choices.set(conflict.sourcePath, answer.choice);
      continue;
    }
    choices.set(conflict.sourcePath, applyToAll);
  }
  return choices;
};

// Whether a planned conflict sits inside a selected folder. The planner builds
// nested paths from the selected path itself, so the prefix matches exactly.
export const isInsideFolder = (path: string, folder: string) =>
  path.startsWith(folder) && /[\\/]/.test(path[folder.length] ?? "");
