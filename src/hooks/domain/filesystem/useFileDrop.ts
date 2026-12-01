// Handles native drag-and-drop into the file view and tab targets.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { fileDropListenerReady, releaseDropStage } from "@/api";
import type { TransferMode } from "@/types";
import { FileDropQueue } from "./nativeFileDrag";
import type { NativeFileDrag } from "./nativeFileDrag";
import {
  getDropTargetFromPoint,
  makeDebug,
  normalizeDropPath,
  toMessage,
} from "@/lib";
import { usePromptStore, useTransferStore } from "@/modules";
import { dispatchTransfer } from "@/modules/remoteTransfer";
import { captureRemoteTabDrop, prepareRemoteTabDrop } from "@/modules/remoteTabDrop";
import { getPaneDirectory, type RemotePaneDirectory } from "@/hooks/ui/menus/usePaneTransferTarget";
import { useRemoteDrag } from "@/modules/remoteDrag";
import { captureMoveHistoryWorkspace } from "@/modules/recentMoveStore";
import type { PromptConfig } from "@/modules";
import type { DropTarget } from "@/lib";
import { createTabLocationHover, getTabLocationDropTarget, openDroppedLocation } from "@/lib/tabLocationDrop";
import {
  planDropTransfer,
  resolveDropTransferConflicts,
} from "./dropTransferPlanning";
import type { ResolvedDropTransferPlan } from "./dropTransferPlanning";
import type { UndoMoveEntry } from "./fileManagerUndo";
import { runDropTransfer } from "./runDropTransfer";
import { useTabDropSubmenu } from "./useTabDropSubmenu";
import type { BeginFileActivity } from "./useFileActivity";

type UseFileDropOptions = {
  beginFileActivity: BeginFileActivity;
  currentPath: string;
  onRefresh?: () => void;
  onRecordMoveUndo?: (entries: UndoMoveEntry[]) => void;
  onTransferInFlightChange?: (active: boolean) => void;
  enabled?: boolean;
  enableTabDropSubfolders?: boolean;
  enableTabDropParentFolder?: boolean;
};

type ClientPoint = {
  x: number;
  y: number;
};

const log = makeDebug("drop");

function remoteFor(target: DropTarget) {
  if (!target.pane || (target.kind !== "remote-pane" && target.kind !== "remote-entry" && target.kind !== "remote-crumb")) return;
  const directory = getPaneDirectory(target.pane);
  if (directory?.kind !== "remote") return;
  if (target.kind === "remote-crumb" && (target.profileId !== directory.profileId || target.sessionId !== directory.sessionId)) return;
  if (target.kind === "remote-pane" && target.path !== directory.path) return;
  return directory;
}

const getClientPoint = (position: ClientPoint): ClientPoint => {
  const scale = window.devicePixelRatio || 1;
  return {
    x: position.x / scale,
    y: position.y / scale,
  };
};


export const useFileDrop = ({
  beginFileActivity,
  currentPath,
  onRefresh,
  onRecordMoveUndo,
  onTransferInFlightChange,
  enabled = true,
  enableTabDropSubfolders = false,
  enableTabDropParentFolder = false,
}: UseFileDropOptions) => {
  const tabDropMenuEnabled = enabled && (enableTabDropSubfolders || enableTabDropParentFolder);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [dropTargetTabId, setDropTargetTabId] = useState<string | null>(null);
  const [dragPoint, setDragPoint] = useState<ClientPoint | null>(null);
  const [hoveredPane, setHoveredPane] = useState<DropTarget["pane"]>();
  const [backgroundHovered, setBackgroundHovered] = useState(false);
  // Cache the normalized path to keep drop comparisons cheap.
  const currentPathKeyRef = useRef(normalizeDropPath(currentPath));
  const refreshRef = useRef(onRefresh);
  const activeTransfers = useRef(0);
  const [dropQueue] = useState(() => new FileDropQueue());
  const [highlightTabStrip] = useState(createTabLocationHover);
  const promptStore = useMemo(() => usePromptStore.getState(), []);
  const registerTransferJob = useTransferStore((state) => state.registerFileJob);
  const {
    submenu: tabDropSubmenu,
    updateTarget: updateTabDropSubmenuTarget,
    closeSubmenu: closeTabDropSubmenu,
  } = useTabDropSubmenu({
    enabled: tabDropMenuEnabled,
    includeSubfolders: enableTabDropSubfolders,
    includeParent: enableTabDropParentFolder,
  });

  const setDropTarget = useCallback((target: DropTarget | null) => {
    if (target?.kind === "remote-crumb" && !remoteFor(target)) target = null;
    const remoteTarget = target?.kind === "remote-entry" || target?.kind === "remote-crumb" ? target : null;
    if (useRemoteDrag.getState().remoteTarget !== remoteTarget) useRemoteDrag.setState({ remoteTarget });
    setHoveredPane(target?.pane);
    setBackgroundHovered(target?.kind === "pane" || target?.kind === "remote-pane");
    if (!target || target.kind === "pane" || target.kind === "remote-pane") {
      setDropTargetPath(null);
      setDropTargetTabId(null);
      updateTabDropSubmenuTarget(null);
      return;
    }
    if (target.kind === "tab" || (target.kind === "remote-tab" && !target.tabPath) || target.kind === "tab-submenu") {
      setDropTargetTabId((prev) => (prev === target.tabId ? prev : target.tabId ?? null));
      setDropTargetPath(null);
      updateTabDropSubmenuTarget(target);
      return;
    }
    if (target.kind === "tab-destination" || target.kind === "remote-tab") {
      setDropTargetPath((prev) => (prev === target.path ? prev : target.path));
      setDropTargetTabId((prev) => (prev === target.tabId ? prev : target.tabId ?? null));
      updateTabDropSubmenuTarget(target);
      return;
    }
    setDropTargetPath((prev) => (prev === target.path ? prev : target.path));
    setDropTargetTabId(null);
    updateTabDropSubmenuTarget(target);
  }, [updateTabDropSubmenuTarget]);

  const clearDragState = useCallback(() => {
    highlightTabStrip(null);
    setDragPoint(null);
    setDropTarget(null);
    closeTabDropSubmenu();
  }, [closeTabDropSubmenu, highlightTabStrip, setDropTarget]);
  useEffect(() => useRemoteDrag.subscribe((state, previous) => {
    if (state.target !== previous.target) setDropTarget(state.target);
    if (!tabDropMenuEnabled || state.preview === previous.preview) return;
    if (!state.preview) { setDragPoint(null); closeTabDropSubmenu(); return; }
    const point = { x: state.preview.x, y: state.preview.y };
    setDragPoint(point);
    // Hover can reveal valid subfolders even when dropping on the tab itself is a no-op.
    if (!state.target) updateTabDropSubmenuTarget(getDropTargetFromPoint(point.x, point.y));
  }), [setDropTarget, tabDropMenuEnabled, closeTabDropSubmenu, updateTabDropSubmenuTarget]);

  useLayoutEffect(() => {
    currentPathKeyRef.current = normalizeDropPath(currentPath);
  }, [currentPath]);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  const executeDrop = useCallback(
    async (plan: ResolvedDropTransferPlan, dropStage?: number, moveHistoryWorkspace?: string | null) => {
      if (log.enabled) {
        log("drop-handle: count=%d destination=%s", plan.items.length, plan.destination);
      }

      activeTransfers.current++;
      if (activeTransfers.current === 1) onTransferInFlightChange?.(true);
      try {
        await runDropTransfer({
          plan,
          dropStage,
          moveHistoryWorkspace,
          promptStore: {
            // A finished transfer can report issues while a later drop is
            // waiting for an overwrite decision.
            showPrompt: (prompt: PromptConfig) => {
              void dropQueue.add(() => promptStore.showPrompt(prompt));
            },
          },
          currentPathKey: currentPathKeyRef.current,
          onRefresh: refreshRef.current,
          onRecordMoveUndo,
          registerTransferJob,
        });
      } finally {
        activeTransfers.current--;
        if (activeTransfers.current === 0) onTransferInFlightChange?.(false);
      }
    },
    [
      dropQueue,
      onRecordMoveUndo,
      onTransferInFlightChange,
      promptStore,
      registerTransferJob,
    ],
  );

  const dropErrorQueued = useRef(false);
  const queueDropError = useCallback(async (message: string) => {
    if (dropErrorQueued.current) return;
    dropErrorQueued.current = true;
    // A pending conflict prompt holds the staged files until it resolves.
    // Keep a later drop error from replacing that prompt.
    await dropQueue.add(async () => {
      dropErrorQueued.current = false;
      promptStore.showPrompt({ title: "Drop failed", content: message, confirmLabel: "OK", cancelLabel: null });
    });
  }, [dropQueue, promptStore]);

  const performDrop = useCallback(async (
    paths: string[], target: string, mode: TransferMode, dropStage: number | undefined,
    moveHistoryWorkspace: ReturnType<typeof captureMoveHistoryWorkspace>,
  ) => {
    if (dropStage != null && /^[\s\u0085]|[\s\u0085]$/u.test(target)) {
      await queueDropError("Choose a destination folder whose name does not end in whitespace.");
      return;
    }
    // Capture the destination on release, even when an earlier drop has a prompt open.
    const plan = planDropTransfer(paths, target, mode);
    if (!plan) return;
    const transfer = async () => {
      const finishWaiting = dropQueue.busy
        ? beginFileActivity(`Drop queued for ${plan.destination}`) : null;
      const resolvedPlan = await dropQueue.add(() => {
        finishWaiting?.();
        return resolveDropTransferConflicts(plan, promptStore);
      });
      if (resolvedPlan) await executeDrop(resolvedPlan, dropStage, moveHistoryWorkspace);
    };
    try {
      await dispatchTransfer({ kind: "local", paths: plan.items.map(item => item.candidate.path) },
        plan.destination, mode, { localTransfer: transfer });
    } catch (error) {
      await queueDropError(toMessage(error, "Unable to prepare the dropped files."));
    }
  }, [beginFileActivity, dropQueue, executeDrop, promptStore, queueDropError]);

  const pendingDrops = useRef(new Map<number, {
    target: DropTarget;
    remote?: RemotePaneDirectory;
    workspace: ReturnType<typeof captureMoveHistoryWorkspace>;
    finish: () => void;
  }>());
  const onDragEvent = useRef<(event: NativeFileDrag) => void>(() => {});
  useLayoutEffect(() => {
    const dispatch = async (paths: string[], target: DropTarget, mode: TransferMode, stage: number | undefined,
      workspace: ReturnType<typeof captureMoveHistoryWorkspace>, remote?: RemotePaneDirectory) => {
      if (target.kind === "tab-submenu") return;
      const moving = stage == null && mode === "move";
      if (target.kind === "remote-tab" || target.kind === "remote-pane" || target.kind === "remote-entry" || target.kind === "remote-crumb") {
        const source = { kind: "local" as const, paths };
        const intent = moving ? "move" : "copy";
        try {
          if (target.kind === "remote-tab") {
            const dest = await prepareRemoteTabDrop(captureRemoteTabDrop(target), paths, moving);
            if (dest) await dispatchTransfer(source, dest, intent, { transferId: dest.transferId, dropStage: stage });
          } else {
            const current = remoteFor(target);
            if (!remote || !current || current.profileId !== remote.profileId || current.sessionId !== remote.sessionId || current.path !== remote.path) {
              throw new Error("The remote destination changed or disconnected while receiving the files. Drop them again.");
            }
            await dispatchTransfer(source, { ...remote, path: target.path }, intent, { dropStage: stage });
          }
        } catch (error) { await queueDropError(toMessage(error, "Could not upload the dropped files.")); }
        return;
      }
      await performDrop(paths, target.path, mode, stage, workspace);
    };
    onDragEvent.current = async (payload) => {
      const pendingId = payload.type === "drop" || payload.type === "error" ? payload.pendingDrop : null;
      const pending = pendingId == null ? undefined : pendingDrops.current.get(pendingId);
      if (pendingId != null) pendingDrops.current.delete(pendingId);
      pending?.finish();
      if (payload.type === "error") {
        if (pendingId == null) clearDragState();
        if (pendingId == null || pending) await queueDropError(payload.message);
        return;
      }
      if (payload.type === "leave") {
        clearDragState();
        return;
      }
      const point = getClientPoint(payload.position);
      if (payload.type === "receiving") {
        const target = getDropTargetFromPoint(point.x, point.y);
        clearDragState();
        if (target && target.kind !== "tab-submenu") {
          pendingDrops.current.set(payload.pendingDrop, {
            target: target.kind === "remote-tab" ? captureRemoteTabDrop(target) : target,
            remote: remoteFor(target),
            workspace: captureMoveHistoryWorkspace(),
            finish: beginFileActivity("Receiving dropped files"),
          });
        }
        return;
      }
      const strip = payload.canOpenFolderTab ? getTabLocationDropTarget(point.x, point.y, false) : null;
      if (payload.type === "drop") {
        try {
          if (pendingId != null) {
            if (pending) {
              await dispatch(payload.paths, pending.target, payload.mode, payload.stage ?? undefined, pending.workspace, pending.remote);
            }
            return;
          }
          const target = strip ? null : getDropTargetFromPoint(point.x, point.y);
          clearDragState();
          if (strip && payload.paths.length === 1 && payload.stage == null) {
            openDroppedLocation(strip, payload.paths[0]);
            return;
          }
          if (target && target.kind !== "tab-submenu") {
            await dispatch(payload.paths, target, payload.mode, payload.stage ?? undefined, captureMoveHistoryWorkspace(), remoteFor(target));
          }
        } finally {
          if (payload.stage != null) await releaseDropStage(payload.stage).catch((error) => log("release drop stage: %o", error));
        }
        return;
      }
      const stripChanged = highlightTabStrip(strip);
      if (strip) {
        if (stripChanged) {
          setDragPoint(null);
          setDropTarget(null);
          closeTabDropSubmenu();
        }
        return;
      }
      const target = getDropTargetFromPoint(point.x, point.y);
      // Only the optional tab submenu uses coordinates to scroll. Ordinary
      // file drags need a render when the hovered destination changes.
      if (tabDropMenuEnabled) {
        setDragPoint((previous) => previous?.x === point.x && previous.y === point.y ? previous : point);
      }
      setDropTarget(target);
    };
  }, [beginFileActivity, clearDragState, closeTabDropSubmenu, highlightTabStrip, performDrop, queueDropError, setDropTarget, tabDropMenuEnabled]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    const receives = pendingDrops.current;

    getCurrentWebview().listen<NativeFileDrag>("stratum-file-drag", ({ payload }) => {
      if (active) onDragEvent.current(payload);
    }).then((stop) => {
      if (!active) return stop();
      unlisten = stop;
      return fileDropListenerReady();
    }).catch((error) => log("drop listener failed: %o", error));
    return () => {
      active = false;
      highlightTabStrip(null);
      receives.forEach(({ finish }) => finish());
      receives.clear();
      unlisten?.();
    };
  }, [enabled, highlightTabStrip]);

  return {
    hoveredPane,
    backgroundHovered,
    dropTargetPath,
    dropTargetTabId,
    dragPoint,
    tabDropSubmenu,
    setDropTarget,
    clearDragState,
  };
};
