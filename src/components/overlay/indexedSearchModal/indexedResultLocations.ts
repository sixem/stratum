// Group selected files by containing folder in result order.
import { folderPathKey, getParentPath } from "@/lib/paths";
import type { IndexedPathMatch } from "@/types";

export function indexedResultLocations(result: IndexedPathMatch, results: readonly IndexedPathMatch[], selected: ReadonlySet<string> | null) {
  const candidates = selected?.has(result.path) ? results.filter(item => selected.has(item.path)) : [result];
  const groups = new Map<string, { folder: string; paths: string[] }>();
  for (const item of candidates) {
    if (item.kind !== "file") continue;
    const folder = item.parentPath || getParentPath(item.path);
    if (!folder) continue;
    const key = folderPathKey(folder);
    const group = groups.get(key);
    if (group) group.paths.push(item.path);
    else groups.set(key, { folder, paths: [item.path] });
  }
  return [...groups.values()];
}
