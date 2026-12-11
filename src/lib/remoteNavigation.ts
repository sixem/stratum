// Remote paths are case sensitive; preserve their exact spelling through tab history.
import type { RemoteTab } from "@/types/tabs";
import { stepLocationHistory, type LocationDestination } from "./locationHistory.ts";

export function navigateRemoteTab(tab: RemoteTab, destination: LocationDestination, offset = 0, expectedPath?: string): RemoteTab {
  const step = stepLocationHistory(
    { path: tab.remote.path, history: tab.remoteHistory, mapVisit: tab.mapVisit, crumbTrailPath: tab.crumbTrailPath },
    destination, offset, expectedPath);
  if (!step) return tab;
  return { ...tab, remote: { ...tab.remote, path: step.path }, remoteHistory: step.history, mapVisit: step.mapVisit,
    scrollTop: 0, crumbTrailPath: step.crumbTrailPath };
}
