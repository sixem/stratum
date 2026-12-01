// Route remote drags to local or remote panes without presenting remote paths as Windows files.
import { useCallback, useEffect, useRef } from "react";
import { getDropTargetFromPoint, type DropTarget } from "@/lib/dropTarget";
import { getPaneDirectory } from "@/hooks/ui/menus/usePaneTransferTarget";
import { dispatchTransfer } from "@/modules/remoteTransfer";
import { createTransferCheck } from "@/lib/transferCommand";
import { useRemoteDrag } from "@/modules/remoteDrag";
import { usePromptStore } from "@/modules/promptStore";
import type { LinkedPane } from "@/lib/paneLink";
import { remoteParent, type RemoteEntry } from "./remoteDirectory";
import { useRemoteHosts } from "@/modules/remoteHosts";
import { captureRemoteTabDrop, prepareRemoteTabDrop } from "@/modules/remoteTabDrop";
import type { EntryDragStart } from "@/types";
import { resolveRemoteDrop } from "./remoteDragPolicy";

// Preserve target identity between pointer moves within the same destination.
const sameTarget = (a: DropTarget | null, b: DropTarget | null) =>
  a === b || Boolean(a && b && a.kind === b.kind && a.pane === b.pane && a.tabId === b.tabId &&
    (a.kind === "tab-submenu" || b.kind === "tab-submenu" || a.path === b.path) && a.profileId === b.profileId && a.sessionId === b.sessionId && a.tabPath === b.tabPath);

export function useRemoteEntryDrag(pane: LinkedPane, profileId: string, sessionId: number, remotePath: string,
  entryByPath: ReadonlyMap<string, RemoteEntry>, parentRowPath: string | null = remoteParent(remotePath)) {
  const release = useRef<() => void>(() => {});
  useEffect(() => () => release.current(), []);
  return useCallback((paths: string[], _folderPath?: string, start?: EntryDragStart) => {
    release.current();
    // Parent rows can be part of a range selection, but are not draggable entries.
    const sourcePaths = paths.filter(path => path !== parentRowPath);
    const entries = sourcePaths.flatMap(path => entryByPath.has(path) ? [entryByPath.get(path)!] : []);
    if (entries.length !== sourcePaths.length) {
      usePromptStore.getState().showPrompt({ title: "Drag unavailable", content: "The selection changed. Refresh and try again.", confirmLabel: "OK", cancelLabel: null });
      return;
    }
    if (!entries.length) return;
    const source = { kind: "remote" as const, folder: { profileId, sessionId, path: remotePath }, entries };
    const blocked = createTransferCheck(source);
    let target: DropTarget | null = null;
    let point = start ? { x: start.x, y: start.y } : { x: 0, y: 0 };
    const firstEntry = entries[0];
    const clear = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", clear, true);
      window.removeEventListener("blur", clear);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      useRemoteDrag.setState({ target: null, remoteTarget: null, preview: null });
      release.current = () => {};
    };
    const update = (modifiers: { ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) => {
      const hit = getDropTargetFromPoint(point.x, point.y);
      const location = hit?.pane ? getPaneDirectory(hit.pane) : undefined;
      const connections = useRemoteHosts.getState().connections;
      const connection = connections[profileId];
      const tabConnection = hit?.kind === "remote-tab" && hit.profileId ? connections[hit.profileId] : undefined;
      const tab = hit?.kind === "remote-tab" && (hit.sessionId === undefined || hit.sessionId === tabConnection?.sessionId)
        ? captureRemoteTabDrop(hit) : undefined;
      const drop = connection?.status === "connected" && connection.sessionId === sessionId
        ? resolveRemoteDrop(hit, pane, location, modifiers, blocked, tab)
        : null;
      const nextTarget = drop?.target ?? null;
      if (!sameTarget(target, nextTarget)) target = nextTarget;
      const remote = target?.kind === "remote-pane" || target?.kind === "remote-entry" || target?.kind === "remote-crumb";
      useRemoteDrag.setState({ target, remoteTarget: remote ? target : null,
        preview: { name: firstEntry.name, isDir: firstEntry.isDir,
          count: entries.length, ...point, action: drop?.mode ?? "unavailable" } });
      return drop;
    };
    const move = (event: PointerEvent) => {
      if (!(event.buttons & 1)) { clear(); return; }
      point = { x: event.clientX, y: event.clientY };
      update(event);
    };
    const up = (event: PointerEvent) => {
      point = { x: event.clientX, y: event.clientY };
      const drop = update(event);
      clear();
      if (!drop) return;
      const submit = async () => {
        if ("tab" in drop) {
          const destination = await prepareRemoteTabDrop(drop.tab, sourcePaths, drop.mode === "move");
          if (destination) await dispatchTransfer(source, destination, drop.mode, { transferId: destination.transferId });
        } else {
          await dispatchTransfer(source, drop.destination, drop.mode);
        }
      };
      void submit().catch(error => usePromptStore.getState().showPrompt({
        title: "Transfer failed", content: String(error), confirmLabel: "OK", cancelLabel: null,
      }));
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); clear(); }
      else if (event.key === "Control" || event.key === "Shift" || event.key === "Alt") update(event);
    };
    release.current = clear;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", clear, true);
    window.addEventListener("blur", clear);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    if (start) update(start);
  }, [pane, profileId, sessionId, remotePath, entryByPath, parentRowPath]);
}
