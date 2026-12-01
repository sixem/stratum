// A drop owns its Work row while waiting for SSH, then hands its ID to the transfer queue.
import { invoke } from "@tauri-apps/api/core";
import { getPaneDirectory } from "@/hooks/ui/menus/usePaneTransferTarget";
import { reportRemotePreflightEnd } from "./remoteTransfer";
import { connectRemote, useRemoteHosts } from "./remoteHosts";
import { getPaneSessionStore } from "./sessionStore";
import { useTransferStore } from "./transferStore";
import type { DropTarget } from "@/lib/dropTarget";

export type RemoteTabTarget = Pick<DropTarget, "tabId" | "profileId" | "sessionId" | "tabPath"> & { path: string; resolvedPath?: string };
const panes = ["main", "bottom"] as const;

function listedTabPath(target: RemoteTabTarget) {
  if (target.tabPath !== undefined) return;
  for (const pane of panes) {
    const directory = getPaneDirectory(pane);
    if (directory?.kind === "remote" && directory.tabId === target.tabId && directory.profileId === target.profileId &&
        directory.sessionId === target.sessionId && directory.displayedPath === target.path) return directory.path;
  }
}

export function captureRemoteTabDrop<T extends RemoteTabTarget>(target: T) {
  const connection = target.profileId ? useRemoteHosts.getState().connections[target.profileId] : undefined;
  const sessionId = target.sessionId ?? (connection?.status === "connected" ? connection.sessionId : undefined);
  return { ...target, sessionId, resolvedPath: target.resolvedPath ?? listedTabPath({ ...target, sessionId }) };
}

export async function prepareRemoteTabDrop(target: RemoteTabTarget, paths: string[], moving: boolean) {
  const profile = useRemoteHosts.getState().profiles.find(item => item.id === target.profileId);
  if (!profile) throw new Error("The destination host is no longer available.");
  if (target.sessionId !== undefined && useRemoteHosts.getState().connections[profile.id]?.sessionId !== target.sessionId) {
    throw new Error("The destination session changed. Drop the files again.");
  }
  const controller = new AbortController();
  const store = useTransferStore.getState();
  const preflight = useRemoteHosts.getState().connections[profile.id]?.status !== "connected"
    ? store.startJob({ label: `Connecting to ${profile.name}`, items: paths, total: paths.length, kind: moving ? "move" : "copy",
      cancelPreflight: () => controller.abort() }) : undefined;
  try {
    await connectRemote(profile, controller.signal);
    controller.signal.throwIfAborted();
    const sessionId = useRemoteHosts.getState().connections[profile.id]?.sessionId;
    if (!sessionId) throw new Error("The destination host is disconnected.");
    const checkTab = () => {
      const tab = panes.flatMap(pane => getPaneSessionStore(pane).getState().tabs).find(item => item.id === target.tabId);
      if (tab?.kind !== "remote" || tab.remote.hostId !== profile.id || tab.remote.path !== (target.tabPath ?? target.path) ||
          useRemoteHosts.getState().connections[profile.id]?.sessionId !== sessionId ||
          (target.sessionId !== undefined && target.sessionId !== sessionId)) {
        throw new Error("The destination tab changed. Drop the files again.");
      }
    };
    checkTab();
    const listed = listedTabPath({ ...target, sessionId });
    if (listed !== undefined && target.resolvedPath !== undefined && listed !== target.resolvedPath) {
      throw new Error("The destination folder changed. Drop the files again.");
    }
    // Submenu rows already use paths from the server. An inactive tab may only have an alias.
    let path = target.resolvedPath ?? listed ?? (target.tabPath !== undefined || target.path === "/" ? target.path : undefined);
    if (path === undefined) {
      const resolved = await invoke<{ kind: string; path: string }>("remote_resolve_target", { profileId: profile.id, sessionId, path: target.path });
      controller.signal.throwIfAborted();
      checkTab();
      if (resolved.kind !== "directory") throw new Error("The destination is no longer a folder.");
      path = resolved.path;
    }
    if (preflight) store.finishPreflight(preflight.id, "ready");
    return { profileId: profile.id, sessionId, path, transferId: preflight?.id };
  } catch (error) {
    if (preflight) {
      store.finishPreflight(preflight.id, controller.signal.aborted ? "cancelled" : "failed");
      reportRemotePreflightEnd(preflight.id, controller.signal.aborted);
    }
    if (!controller.signal.aborted) throw error;
  }
}
