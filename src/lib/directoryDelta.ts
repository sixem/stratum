// Applies a folder watch's changed rows to a displayed local listing without
// reading the whole folder again. The listing order comes from the native
// comparator, which compareFolderEntries mirrors for local folders.
import type { FileEntry, SortState } from "@/types";
import { compareFolderEntries } from "./folderEntryOrder.ts";
import { folderPathKey } from "./paths.ts";

// Larger watch batches read the whole folder, which is cheaper than many stats.
export const WATCH_PATCH_PATH_LIMIT = 256;

export type DirectoryDelta = {
  entries: FileEntry[];
  // Change in the folder's total entry count.
  countChange: number;
};

/**
 * Removes every row named in `changedPaths` and inserts the `fresh` rows that
 * still exist, keeping the listing's sort order. `entries` must already be in
 * that order. Rows in `fresh` that were not named are treated as changed too.
 */
export function applyDirectoryDelta(
  entries: readonly FileEntry[],
  changedPaths: Iterable<string>,
  fresh: readonly FileEntry[],
  sort: SortState,
): DirectoryDelta {
  const changed = new Set<string>();
  for (const path of changedPaths) changed.add(folderPathKey(path));
  for (const entry of fresh) changed.add(folderPathKey(entry.path));

  const compare = (a: FileEntry, b: FileEntry) => compareFolderEntries(a, b, sort, false);
  const inserted = [...new Map(fresh.map((entry) => [folderPathKey(entry.path), entry])).values()]
    .sort(compare);
  const next: FileEntry[] = [];
  let removed = 0;
  let index = 0;
  // Both lists are sorted, so one merge pass keeps this linear in the folder size.
  for (const entry of entries) {
    if (changed.has(folderPathKey(entry.path))) {
      removed += 1;
      continue;
    }
    while (index < inserted.length && compare(inserted[index], entry) < 0) {
      next.push(inserted[index++]);
    }
    next.push(entry);
  }
  while (index < inserted.length) next.push(inserted[index++]);
  return { entries: next, countChange: inserted.length - removed };
}
