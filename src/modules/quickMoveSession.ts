// Keep the source selection and pane callback stable throughout destination search.
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { DestinationCheck } from "@/lib/moveDestination";
import { createTransferCheck } from "@/lib/transferCommand";
import { useIndexedSearchUiStore } from "./indexedSearchUiStore";
import { usePromptStore } from "./promptStore";
import { useSettingsStore } from "./settings.store";
import { dispatchTransfer } from "./remoteTransfer";
import { currentMoveSession, hasConnectedHost, type RemoteMoveLocation } from "./remoteQuickMoveFolders";
import { useRemoteHosts } from "./remoteHosts";
import { toMessage } from "@/lib/fsUtils";
import type { RemoteEntry } from "@/components/remote/remoteDirectory";
import { useWorkspaceStore } from "./workspaceStore";

type MoveEntries = (paths: string[], destination: string) => void;

export type MoveDestination = string | RemoteMoveLocation;
type Source = { kind: "local"; paths: string[]; onMove: MoveEntries } |
  { kind: "remote"; folder: RemoteMoveLocation; entries: RemoteEntry[] };

type QuickMoveRequest = {
  itemCount: number;
  workspaceId: string | null;
  source: Source;
  isDestinationDisabled: (target: MoveDestination) => DestinationCheck;
};

export const useQuickMoveSession = create<{ request: QuickMoveRequest | null }>(() => ({ request: null }));

function beginQuickMove(source: Source) {
  const itemCount = source.kind === "local" ? source.paths.length : source.entries.length;
  if (!itemCount || (!useSettingsStore.getState().indexedSearchEnabled && !hasConnectedHost(useRemoteHosts.getState())) ||
      usePromptStore.getState().prompt || useIndexedSearchUiStore.getState().open || useQuickMoveSession.getState().request) return false;
  const check = createTransferCheck(source);
  useQuickMoveSession.setState({ request: { itemCount, source, isDestinationDisabled: target => check(target, "move"),
    workspaceId: useWorkspaceStore.getState().activeId } });
  return true;
}

export function openQuickMove(paths: readonly string[], onMove: MoveEntries) {
  return beginQuickMove({ kind: "local", paths: [...paths], onMove });
}

export function openRemoteQuickMove(folder: RemoteMoveLocation, entries: RemoteEntry[]) {
  if (!currentMoveSession(folder)) return false;
  return beginQuickMove({ kind: "remote", folder, entries });
}

export const closeQuickMove = (request: QuickMoveRequest) => {
  if (useQuickMoveSession.getState().request === request) useQuickMoveSession.setState({ request: null });
};

export const confirmQuickMove = async (request: QuickMoveRequest, target: MoveDestination) => {
  const validRequest = () => useQuickMoveSession.getState().request === request &&
    useWorkspaceStore.getState().activeId === request.workspaceId;
  if (!validRequest()) return;
  let destination = target;
  try {
    if (request.isDestinationDisabled(target) === true) return "Choose a different folder.";
    if (typeof target === "string") {
      if (!useSettingsStore.getState().indexedSearchEnabled ||
          !await invoke<boolean>("quick_move_destination_exists", { path: target })) return "Folder unavailable.";
    } else {
      if (!currentMoveSession(target)) return "The destination host disconnected. Select a connected folder.";
      const resolved = await invoke<{ kind: string; path: string }>("remote_resolve_target", {
        profileId: target.profileId, sessionId: target.sessionId, path: target.path,
      });
      if (!currentMoveSession(target)) return "The destination session changed. Select the folder again.";
      if (resolved.kind !== "directory") return "The remote destination is no longer a folder.";
      destination = { ...target, path: resolved.path };
    }
  } catch (error) {
    return toMessage(error, "Couldn't check this folder.");
  }
  if (!validRequest()) return;
  if (typeof destination === "string" && !useSettingsStore.getState().indexedSearchEnabled) return "Folder unavailable.";
  if (usePromptStore.getState().prompt) return "Finish the open prompt first.";
  const { source } = request;
  if (source.kind === "remote" && !currentMoveSession(source.folder)) return "The source session changed. Select the items again.";
  try {
    await dispatchTransfer(source, destination, "move", {
      isCurrent: () => validRequest() && !usePromptStore.getState().prompt,
      onReady: () => closeQuickMove(request),
      localTransfer: source.kind === "local" ? source.onMove : undefined,
    });
  } catch (error) {
    return toMessage(error, "Couldn't move the selected items.");
  }
};
