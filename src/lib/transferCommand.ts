// Decide which transfers a selection supports before advertising or dispatching them.
import { createMoveDestinationGuard, type DestinationCheck } from "./moveDestination.ts";
import type { FileEntry, TransferMode } from "../types/fs.ts";

export type TransferAction = Exclude<TransferMode, "auto">;
export type RemoteFolder = { profileId: string; sessionId: number; path: string };
export type TransferDestination = string | RemoteFolder;
type Candidate = string | (Omit<RemoteFolder, "sessionId"> & { sessionId?: number });
type RemoteItem = Pick<FileEntry, "path" | "isDir" | "isSymlink">;
export type TransferSource<T extends RemoteItem = FileEntry> =
  | { kind: "local"; paths: string[] }
  | { kind: "remote"; folder: RemoteFolder; entries: readonly T[] };

export function canRenameInSession(folder: RemoteFolder, target: Candidate, action: TransferMode) {
  return action === "move" && typeof target !== "string" &&
    folder.profileId === target.profileId && folder.sessionId === target.sessionId;
}

// True blocks the action. A deferred check asks Windows about ambiguous local paths.
export function createTransferCheck<T extends RemoteItem>(source: TransferSource<T>):
  (target: Candidate, action: TransferMode) => DestinationCheck {
  if (source.kind === "local") {
    if (!source.paths.length) return () => true;
    let checkLocal: ReturnType<typeof createMoveDestinationGuard> | undefined;
    return (target, action) => {
      if (typeof target !== "string") return action === "auto" || !target.path;
      checkLocal ??= createMoveDestinationGuard(source.paths);
      return checkLocal(target);
    };
  }
  const { entries, folder } = source;
  const hasLink = entries.some(entry => entry.isSymlink);
  return (target, action) => {
    if (action === "auto" || !entries.length || !(typeof target === "string" ? target : target.path) ||
        (hasLink && !canRenameInSession(folder, target, action))) return true;
    if (typeof target === "string" || target.profileId !== folder.profileId) return false;
    if (target.sessionId !== undefined && target.sessionId !== folder.sessionId) return true;
    return target.path === folder.path || entries.some(entry =>
      target.path === entry.path || (entry.isDir && !entry.isSymlink && target.path.startsWith(entry.path + "/")));
  };
}
