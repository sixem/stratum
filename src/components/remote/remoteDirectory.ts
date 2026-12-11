// Remote names are case-sensitive. Whitespace and backslashes can be literal filename characters.
import type { SortState } from "@/types";
import type { RemoteEntry } from "../../types/remote.ts";
import { compareFolderEntries } from "../../lib/folderEntryOrder.ts";

export type { RemoteEntry };

export { remoteParent, remoteCrumbs } from "../../lib/remotePaths.ts";

export function sortRemoteEntries(entries: RemoteEntry[], sort: SortState, showHidden: boolean) {
  const visible = showHidden ? entries.slice() : entries.filter(entry => !entry.name.startsWith("."));
  return visible.sort((a, b) => compareFolderEntries(a, b, sort, true));
}

// Filtering an ordered listing preserves its sort order and avoids sorting while typing.
export function filterRemoteEntries(entries: RemoteEntry[], search: string) {
  const query = search.toLowerCase();
  return query ? entries.filter(entry => entry.name.toLowerCase().includes(query)) : entries;
}

export const canBrowseEntry = (entry: RemoteEntry) => entry.isDir;

// Large images can use a cached gallery thumbnail; the backend only reads
// original image bytes automatically when the file is within its limit.
export const canPreviewRemote = (entry: RemoteEntry) => !entry.isDir && !entry.isSymlink &&
  entry.size !== null && entry.size > 0 && /\.(?:jpe?g|jpe|jfif|png|webp|gif|bmp|tiff?|ico)$/i.test(entry.name);

export const canPreviewRemoteVideo = (entry: RemoteEntry) => !entry.isDir && !entry.isSymlink &&
  entry.size !== null && entry.size > 0 && entry.modified !== null &&
  /\.(?:mp4|m4v|webm|mov|mkv|avi|wmv|mpeg|mpg|mpe|flv|3gp|ogv)$/i.test(entry.name);
