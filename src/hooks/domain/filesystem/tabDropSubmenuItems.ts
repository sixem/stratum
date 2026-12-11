// Folder rows for the drag-drop tab submenu: building them from a listing,
// caching them per folder, and reading a local folder's subfolders.
import { listDir } from "@/api";
import { useSettingsStore } from "@/modules/settings.store";
import { getDirectoryChildVersion } from "@/modules";
import type { DropTargetSubmenuItem } from "@/lib";
import { folderPathKey, getPathName } from "@/lib";

const TAB_SUBMENU_CACHE_LIMIT = 24;

export type CachedSubmenuEntry = {
  items: DropTargetSubmenuItem[];
  version: number;
};

const sortSubmenuItems = (items: DropTargetSubmenuItem[]) =>
  [...items].sort((left, right) =>
    left.name.localeCompare(right.name, undefined, {
      numeric: true,
      sensitivity: "base",
    }),
  );

const toSubmenuItems = (entries: { isDir: boolean; name: string; path: string }[]) =>
  sortSubmenuItems(
    entries
      .filter((entry) => entry.isDir)
      .map((entry) => ({
        name: getPathName(entry.path) || entry.name,
        path: entry.path,
      })),
  );

export const itemBelongsToSubmenu = (items: DropTargetSubmenuItem[], path: string) => {
  const pathKey = folderPathKey(path);
  return items.some((item) => folderPathKey(item.path) === pathKey);
};

// Marks an entry as most recently used and drops the oldest past the limit.
export const touchSubmenuCache = (cache: Map<string, CachedSubmenuEntry>, key: string, entry: CachedSubmenuEntry) => {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > TAB_SUBMENU_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
};

// Lists a local folder's subfolders, reading again when a file operation
// changes the folder while the listing is in flight. Returns null once the
// request is no longer current.
export const listLocalSubmenuFolders = async (
  path: string,
  isCurrent: () => boolean,
): Promise<CachedSubmenuEntry | null> => {
  let version = getDirectoryChildVersion(path);
  while (true) {
    const result = await listDir(path, {
      sort: { key: "name", dir: "asc" },
      fast: true,
      showHidden: useSettingsStore.getState().showHiddenItems,
    }).catch(() => null);
    if (!isCurrent()) return null;
    const latestVersion = getDirectoryChildVersion(path);
    if (version !== latestVersion) {
      version = latestVersion;
      continue;
    }
    return { items: result ? toSubmenuItems(result.entries) : [], version };
  }
};
