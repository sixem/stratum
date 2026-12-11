// Back and forward history for tabs whose folders are display paths rather than
// Windows paths: remote (SFTP) and portable device tabs. Paths are case sensitive
// and kept exactly as the source names them.
import type { FolderMapVisit, FolderVisit, TabHistory } from "@/types/tabs";
import { jumpThroughTabHistory, visitPath } from "./tabHistoryStacks.ts";
import { resolveCrumbTrailPath } from "./crumbTrail.ts";

export const LOCATION_HISTORY_LIMIT = 40;

// A new folder to visit, or a step through the existing stacks. "listing" asks for
// the folder's listing even when the same folder is open in the Folder Map.
export type LocationDestination = { path: string; intent?: "listing" } | "back" | "forward";

export type LocationStep = {
  path: string;
  history: TabHistory;
  // Set when the step lands on a Folder Map visit rather than a plain listing.
  mapVisit?: FolderMapVisit;
  crumbTrailPath: string;
};

type LocationState = {
  path: string;
  history?: TabHistory;
  // Only remote tabs open the Folder Map; device tabs leave this undefined.
  mapVisit?: FolderMapVisit;
  crumbTrailPath: string;
};

// Returns the tab's next location, or null when nothing changes (same folder,
// empty stack, a stale expectedPath or a path that isn't absolute).
export function stepLocationHistory(
  state: LocationState,
  destination: LocationDestination,
  offset = 0,
  expectedPath?: string,
): LocationStep | null {
  const { back = [], forward = [] } = state.history ?? {};
  const from = state.path;
  const history = { back: [...back], forward: [...forward] };
  const current: FolderVisit = state.mapVisit ?? from;
  if (typeof destination === "object" && destination.path === from &&
      (!state.mapVisit || destination.intent !== "listing")) return null;
  // Leaving one Map visit for another folder keeps the Map open there.
  const next = typeof destination === "object"
    ? (state.mapVisit && !destination.intent ? { path: destination.path, id: crypto.randomUUID() } : destination.path)
    : jumpThroughTabHistory(history, destination, current, offset, LOCATION_HISTORY_LIMIT, expectedPath);
  if (!next || next === current) return null;
  const path = visitPath(next);
  if (!path.startsWith("/")) return null;
  if (typeof destination === "object") {
    history.back = [...back.slice(-(LOCATION_HISTORY_LIMIT - 1)), current];
    history.forward = [];
  }
  return {
    path,
    history,
    mapVisit: typeof next === "object" ? next : undefined,
    crumbTrailPath: resolveCrumbTrailPath(path, state.crumbTrailPath || from, true),
  };
}
