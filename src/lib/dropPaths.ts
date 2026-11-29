// Shared helpers for normalizing drag/drop paths.
// Centralizing this logic keeps drop handling consistent across UI surfaces.
import { folderPathKey, getParentPath, getPathName } from "./paths.ts";

export type DropCandidate = {
  path: string;
  name: string;
  isSameDirectory: boolean;
  comparePath?: string;
};

// Normalize drag/drop paths that may include URL or extended-length prefixes.
export const sanitizeDropPath = (path: string) => {
  if (!path.trim()) return "";
  if (!/^file:\/\//i.test(path)) return path;
  try {
    const url = new URL(path);
    const name = decodeURIComponent(url.pathname).replace(/\//g, "\\");
    if (url.hostname) return "\\\\" + url.hostname + name;
    return name.replace(/^\\([a-z]:\\)/i, "$1");
  } catch {
    return "";
  }
};

export const dropSpelling = (path: string) => {
  const cleaned = sanitizeDropPath(path);
  if (!cleaned) return "";
  // Strip equivalent prefixes only for comparisons. A volume GUID path has
  // no usable drive-relative spelling, and long paths need their original prefix.
  return folderPathKey(cleaned)
    .replace(/^\\\\\?\\unc\\/i, "\\\\")
    .replace(/^\\\\\?\\([a-z]:)/i, "$1");
};

export const normalizeDropPath = (path: string) => dropSpelling(path).toLowerCase().replace(/\\+$/, "");

export const joinPath = (base: string, name: string) => {
  const trimmed = base.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return name;
  return `${trimmed}\\${name}`;
};

// Only an exact spelling is a local no-op. Ask Windows about case-only matches.
export const buildDropCandidate = (
  path: string,
  destination: string,
): DropCandidate | null => {
  const cleaned = sanitizeDropPath(path);
  if (!cleaned) return null;
  const normalized = dropSpelling(cleaned);
  if (!normalized) return null;
  const parent = getParentPath(cleaned) ?? "";
  const parentKey = dropSpelling(parent);
  const destinationKey = dropSpelling(destination);
  const isSameDirectory =
    normalized === destinationKey ||
    (parentKey !== "" && parentKey === destinationKey);
  let comparePath: string | undefined;
  if (!isSameDirectory) {
    const folded = destinationKey.toLowerCase();
    if (parentKey.toLowerCase() === folded) comparePath = parent;
    else if (normalized.toLowerCase() === folded) comparePath = cleaned;
  }
  return {
    path: cleaned,
    name: getPathName(cleaned),
    isSameDirectory,
    comparePath,
  };
};
