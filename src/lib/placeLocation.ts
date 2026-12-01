// Keep the spelling used by local folder views and the exact remote path within each host.
import { folderPathKey, tabLabel } from "./paths";
import type { Place } from "@/types/fs";

export type PlaceLocation = Pick<Place, "path" | "hostId">;
export type PlaceReference = string | PlaceLocation;

export const remoteFolderKey = (hostId: string, path: string) => JSON.stringify([hostId, path]);

export function placeKey(ref: PlaceReference) {
  if (typeof ref !== "string" && ref.hostId) return remoteFolderKey(ref.hostId, ref.path);
  const path = typeof ref === "string" ? ref : ref.path;
  return path ? JSON.stringify([folderPathKey(path)]) : null;
}

export function placeName(location: PlaceLocation) {
  return location.hostId ? location.path.split("/").filter(Boolean).pop() ?? "/" : tabLabel(location.path) || location.path;
}
