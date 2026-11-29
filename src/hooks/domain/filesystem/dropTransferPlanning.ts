// Plans drag-and-drop transfers before the UI asks questions or starts backend work.
// Keeping this logic separate helps the hook stay focused on event wiring and hover state.
import { inspectOverwriteTargets, matchingDropPaths } from "@/api";
import { resolveCopyConflicts } from "./copyConflictResolution";
import type { ReviewedOverwrites } from "@/types/fs";
import {
  buildDropCandidate,
  getDriveKey,
  joinPath,
  normalizeDropPath,
} from "@/lib";
import type { DropCandidate } from "@/lib";
import type { PromptConfig } from "@/modules";
import type { TransferMode } from "@/types";

type PromptStoreLike = {
  showPrompt: (prompt: PromptConfig) => void;
};

export type PlannedDropItem = {
  candidate: DropCandidate;
  name: string;
  destination: string;
  shouldMove: boolean;
};

export type DropTransferPlan = {
  mode: TransferMode;
  destination: string;
  destinationKey: string;
  items: PlannedDropItem[];
};

export type ResolvedDropTransferPlan = DropTransferPlan & {
  reviewedOverwrites: ReviewedOverwrites;
  skippedByPrompt: number;
};

export const planDropTransfer = (
  paths: string[],
  targetPath: string,
  mode: TransferMode = "auto",
): DropTransferPlan | null => {
  const trimmed = Array.from(new Set(paths.map((path) => path.trim()).filter(Boolean)));
  if (trimmed.length === 0) return null;

  const destination = targetPath.trim();
  if (!destination) return null;

  const destinationKey = normalizeDropPath(destination);
  if (!destinationKey) return null;

  // Ignore drops that resolve to the same directory or folder itself.
  const candidates = trimmed
    .map((path) => buildDropCandidate(path, destination))
    .filter((candidate): candidate is DropCandidate => Boolean(candidate));
  const meaningful = candidates.filter((candidate) => !candidate.isSameDirectory);
  if (meaningful.length === 0) return null;

  const destinationDriveKey = getDriveKey(destinationKey);
  const items = meaningful
    .map((candidate) => {
      const sourceDriveKey = getDriveKey(normalizeDropPath(candidate.path));
      const shouldMove = mode === "move" || (mode === "auto" &&
        destinationDriveKey != null &&
        sourceDriveKey != null &&
        destinationDriveKey.toLowerCase() === sourceDriveKey.toLowerCase());

      return {
        candidate,
        name: candidate.name,
        destination: joinPath(destination, candidate.name),
        shouldMove,
      };
    })
    .filter((item) => item.name && item.destination);

  if (items.length === 0) return null;

  return {
    mode,
    destination,
    destinationKey,
    items,
  };
};

export const resolveDropTransferConflicts = async (
  plan: DropTransferPlan,
  promptStore: PromptStoreLike,
  newFolder = false,
): Promise<ResolvedDropTransferPlan | null> => {
  const ambiguous = [...new Set(plan.items.flatMap(({ candidate }) => candidate.comparePath ? [candidate.comparePath] : []))];
  if (ambiguous.length) {
    const same = new Set(await matchingDropPaths(plan.destination, ambiguous));
    plan = { ...plan, items: plan.items.filter(({ candidate }) => !candidate.comparePath || !same.has(candidate.comparePath)) };
    if (!plan.items.length) return null;
  }
  // A newly created selection folder has no approved replacements.
  const reviewedOverwrites: ReviewedOverwrites = {};
  if (newFolder) return { ...plan, reviewedOverwrites, skippedByPrompt: 0 };
  const versions = await inspectOverwriteTargets(plan.items.map(item => item.destination));
  const conflicts = plan.items.flatMap(({ candidate, destination }) => {
    const version = versions[destination];
    return version === undefined ? [] : [{
      sourcePath: candidate.path, destinationPath: destination, destinationVersion: version,
    }];
  });
  const decisions = await resolveCopyConflicts(conflicts, promptStore);
  if (!decisions) return null;
  const skipped = new Set<string>();
  for (const choice of decisions) {
    if (choice.action === "skip") {
      skipped.add(choice.sourcePath);
    } else if (choice.destinationVersion !== null) {
      reviewedOverwrites[choice.sourcePath] = {
        destinationPath: choice.destinationPath,
        destinationVersion: choice.destinationVersion,
      };
    }
  }
  const items = plan.items.filter(item => !skipped.has(item.candidate.path));
  return items.length ? { ...plan, items, reviewedOverwrites, skippedByPrompt: skipped.size } : null;
};
