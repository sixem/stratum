// Exact spellings decide ordinary menu choices. Only ambiguous directory names need Windows.
import { dropSpelling, joinPath, sanitizeDropPath } from "./dropPaths.ts";
import { getParentPath, getPathName } from "./paths.ts";

type Matcher = (directory: string, paths: string[], allowMissing?: boolean) => Promise<string[]>;
export type DestinationCheck = boolean | ((match: Matcher) => Promise<boolean>);

export const resolveDestinationCheck = (check: DestinationCheck, match: Matcher) =>
  typeof check === "function" ? check(match) : check;

function location(input: string) {
  const path = sanitizeDropPath(input);
  return { path, key: dropSpelling(path) };
}

export const createMoveDestinationGuard = (paths: readonly string[]) => {
  const sources = paths.map(input => {
    const entry = location(input);
    return { entry, name: getPathName(entry.path), parent: location(getParentPath(entry.path) ?? "") };
  });
  return (destination: string): DestinationCheck => {
    const target = location(destination);
    const { key } = target;
    if (!key || !sources.length) return true;
    const folded = key.toLowerCase();
    const ambiguousParents = new Set<string>();
    const overlaps = new Map<string, Set<string>>();
    let allInDestination = true;

    // Compare the two spellings of the same-length prefix. The first is an existing
    // ancestor, while the prospective output in the second can legitimately be absent.
    const contains = (child: typeof target, ancestor: typeof target, strict = false) => {
      const directory = ancestor.key.endsWith("\\") ? ancestor.key : ancestor.key + "\\";
      if (child.key === ancestor.key) return !strict;
      if (child.key.startsWith(directory)) return true;
      const lower = child.key.toLowerCase();
      if (!lower.startsWith(directory.toLowerCase()) && (strict || lower !== ancestor.key.toLowerCase())) return false;
      let prefix = child.path;
      const levels = child.key.split("\\").length - ancestor.key.split("\\").length;
      for (let i = 0; i < levels; i++) prefix = getParentPath(prefix) ?? prefix;
      const group = overlaps.get(prefix) ?? new Set<string>();
      group.add(ancestor.path);
      overlaps.set(prefix, group);
      return false;
    };
    for (const source of sources) {
      if (source.parent.key.toLowerCase() !== folded) allInDestination = false;
      else if (source.parent.key !== key) ambiguousParents.add(source.parent.path);
      if (contains(target, source.entry)) return true;
      const output = joinPath(key, source.name);
      if (contains(source.entry, { key: output, path: target.path === key ? output : joinPath(target.path, source.name) }, true)) return true;
    }
    if (allInDestination && !ambiguousParents.size) return true;
    if (!overlaps.size && !allInDestination) return false;
    return async match => {
      if (allInDestination && (await match(target.path, [...ambiguousParents])).length === ambiguousParents.size) return true;
      for (const [ancestor, variants] of overlaps) {
        if ((await match(ancestor, [...variants], true)).length) return true;
      }
      return false;
    };
  };
};
