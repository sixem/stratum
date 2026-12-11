// Plans drag-and-drop transfers before the UI asks questions or starts backend work.
// Keeping this logic separate helps the hook stay focused on event wiring and hover state.
import { equivalentDropNames, inspectOverwriteTargets, matchingDropPaths, plainDirectories, planCopyEntries } from "@/api";
import { resolveCopyConflicts } from "./copyConflictResolution";
import { isInsideFolder, resolveFolderConflicts } from "./folderConflictResolution";
import type { ReviewedOverwrites } from "@/types/fs";
import {
  buildDropCandidate,
  getDriveKey,
  getParentPath,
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
  // Folder sources that merge into an existing folder of the same name.
  mergeFolders?: string[];
  skippedByPrompt: number;
};

export const planDropTransfer = (
  paths: string[],
  destination: string,
  mode: TransferMode = "auto",
): DropTransferPlan | null => {
  // Native selections can contain distinct siblings whose names differ only by whitespace.
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length || !destination) return null;

  const destinationKey = normalizeDropPath(destination);
  if (!destinationKey) return null;

  // Ignore drops that resolve to the same directory or folder itself.
  const candidates = unique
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
  const ambiguous = new Set(plan.items.flatMap(({ candidate }) => candidate.comparePath ? [candidate.comparePath] : []));
  if (ambiguous.size) {
    const same = new Set(await matchingDropPaths(plan.destination, [...ambiguous]));
    plan = { ...plan, items: plan.items.filter(({ candidate }) => !candidate.comparePath || !same.has(candidate.comparePath)) };
    if (!plan.items.length) return null;
  }
  const names = [...new Set(plan.items.map(item => item.name))];
  const folded = new Set(names.map(name => name.toUpperCase()));
  const [aliases, versions]: [Record<string, string>, Record<string, string>] = await Promise.all([
    folded.size < names.length ? equivalentDropNames(plan.destination, names) : {},
    newFolder ? {} : inspectOverwriteTargets([...new Set(plan.items.map(item => item.destination))]),
  ]);
  // A move onto its own parent through a junction or mapped drive would find
  // its original name occupied. Compare only those parents before prompting.
  const parents = new Map<PlannedDropItem, string>();
  for (const item of plan.items) {
    if (!item.shouldMove || versions[item.destination] === undefined) continue;
    const parent = getParentPath(item.candidate.path);
    if (parent && !ambiguous.has(parent)) parents.set(item, parent);
  }
  if (parents.size) {
    const same = new Set(await matchingDropPaths(plan.destination, [...new Set(parents.values())], true));
    plan = { ...plan, items: plan.items.filter(item => !same.has(parents.get(item) ?? "")) };
    if (!plan.items.length) return null;
  }
  const nameKeys = new Map(Object.entries(aliases));
  const key = (item: PlannedDropItem) => nameKeys.get(item.name) ?? item.name;
  const seen = new Set<string>();
  const conflicts = plan.items.flatMap(item => {
    const name = key(item);
    const duplicate = seen.has(name);
    seen.add(name);
    const version = versions[item.destination];
    return duplicate || version !== undefined ? [{
      sourcePath: item.candidate.path, destinationPath: item.destination, destinationVersion: duplicate ? null : version,
    }] : [];
  });
  // Folders landing on folders first choose Merge, Replace or Skip. Files
  // that clash inside a merged folder then join the per-file review.
  const occupied = conflicts.filter(conflict => conflict.destinationVersion != null);
  const kinds = occupied.length
    ? await plainDirectories(occupied.flatMap(conflict => [conflict.sourcePath, conflict.destinationPath]))
    : [];
  const folders = occupied.filter((_, index) => kinds[index * 2] && kinds[index * 2 + 1]);
  const folderChoices = folders.length ? await resolveFolderConflicts(folders, promptStore) : new Map();
  if (!folderChoices) return null;
  const merged = [...folderChoices].flatMap(([source, choice]) => choice === "merge" ? [source] : []);
  const nested = merged.length ? (await planCopyEntries(merged, plan.destination)).conflicts : [];
  const decisions = await resolveCopyConflicts(
    [...conflicts.filter(conflict => !folderChoices.has(conflict.sourcePath)), ...nested],
    promptStore,
    seen.size < plan.items.length,
  );
  if (!decisions) return null;
  // Choose one source per destination before a move can retire any originals.
  const skipped = new Set([
    ...decisions.filter(choice => choice.action === "skip").map(choice => choice.sourcePath),
    ...[...folderChoices].flatMap(([source, choice]) => choice === "skip" ? [source] : []),
  ]);
  const winners = new Map<string, PlannedDropItem>();
  for (const item of plan.items) {
    if (!skipped.has(item.candidate.path)) winners.set(key(item), item);
  }
  const items = plan.items.filter(item => winners.get(key(item)) === item);
  const reviewedOverwrites: ReviewedOverwrites = {};
  const mergeFolders: string[] = [];
  for (const { candidate, destination } of items) {
    if (folderChoices.get(candidate.path) === "merge") {
      mergeFolders.push(candidate.path);
    } else if (versions[destination] !== undefined) {
      reviewedOverwrites[candidate.path] = { destinationPath: destination, destinationVersion: versions[destination] };
    }
  }
  // Inside a merged folder, only approved files replace what is there.
  for (const choice of decisions) {
    if (choice.action !== "overwrite" || choice.destinationVersion == null) continue;
    if (!mergeFolders.some(folder => isInsideFolder(choice.sourcePath, folder))) continue;
    reviewedOverwrites[choice.sourcePath] = { destinationPath: choice.destinationPath, destinationVersion: choice.destinationVersion };
  }
  return items.length ? {
    ...plan, items, reviewedOverwrites, skippedByPrompt: plan.items.length - items.length,
    ...(mergeFolders.length ? { mergeFolders } : {}),
  } : null;
};
