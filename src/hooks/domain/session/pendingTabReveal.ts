// Transient reveal requests follow their tab until its first listing commits.
import { folderPathKey } from "@/lib/paths";
import type { NavigationReveal } from "@/types/tabs";

const pending = new Map<string, { folder: string; paths: NavigationReveal }>();

export function queueTabReveal(id: string, folder: string, paths: NavigationReveal) {
  pending.set(id, { folder: folderPathKey(folder), paths });
}

export function getTabReveal(id: string, folder: string) {
  const request = pending.get(id);
  return request?.folder === folderPathKey(folder) ? request.paths : undefined;
}

export function clearTabReveal(id: string) {
  pending.delete(id);
}

export function transferTabReveal(from: string, to: string) {
  const request = pending.get(from);
  if (!request || from === to) return;
  pending.delete(from);
  pending.set(to, request);
}

export function remapTabReveals(mapPath: (path: string) => string) {
  for (const [id, request] of pending) {
    pending.set(id, {
      folder: folderPathKey(mapPath(request.folder)),
      paths: typeof request.paths === "string" ? mapPath(request.paths) : request.paths.map(mapPath),
    });
  }
}
