// Locate an existing tab without conflating case-sensitive local or remote paths.
import { folderPathKey, getParentPath } from "./paths.ts";
import { remoteParent } from "./remotePaths.ts";
import type { Tab } from "../types/tabs.ts";

export type GalleryPane = "main" | "bottom";
export type GalleryOrigin = { pane: GalleryPane; tabId: string; tabPath: string; folderPath: string; search: string };
type PaneTabs = { tabs: Tab[]; activeTabId: string | null };

export type GalleryReveal = {
  pane: GalleryPane;
  tabId?: string;
  tabPath?: string;
  folder: string;
  path: string;
  hostId?: string;
  keepSearch?: boolean;
  expectedSearch?: string;
};

export function planGalleryReveal(
  path: string,
  hostId: string | undefined,
  origin: GalleryOrigin | undefined,
  sessions: Record<GalleryPane, PaneTabs>,
): GalleryReveal | null {
  const folder = hostId ? remoteParent(path) : getParentPath(path);
  if (!folder) return null;
  const preferred = origin?.pane ?? "main";
  const other = preferred === "main" ? "bottom" : "main";
  const sameFolder = (left: string, right: string) => hostId
    ? left === right : folderPathKey(left) === folderPathKey(right);
  const matches = (tab: Tab) => hostId
    ? tab.kind === "remote" && tab.remote.hostId === hostId && sameFolder(tab.remote.path, folder)
    : tab.kind === "folder" && sameFolder(tab.path, folder);

  // The source tab may display a canonical SFTP folder through an alias.
  if (origin && sameFolder(origin.folderPath, folder)) {
    const tab = sessions[origin.pane].tabs.find(candidate => candidate.id === origin.tabId);
    if (tab && (hostId
      ? tab.kind === "remote" && tab.remote.hostId === hostId && tab.remote.path === origin.tabPath
      : tab.kind === "folder" && sameFolder(tab.path, origin.tabPath))) {
      return { pane: origin.pane, tabId: tab.id, tabPath: origin.tabPath, folder, path, hostId,
        keepSearch: tab.search === origin.search, expectedSearch: origin.search };
    }
  }
  for (const pane of [preferred, other] as const) {
    const session = sessions[pane];
    const tab = session.tabs.find(candidate => candidate.id === session.activeTabId && matches(candidate))
      ?? session.tabs.find(matches);
    if (tab) return { pane, tabId: tab.id, tabPath: tab.kind === "remote" ? tab.remote.path : tab.path, folder, path, hostId };
  }
  return { pane: preferred, folder, path, hostId };
}
