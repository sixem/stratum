// Queue remote copies and moves using the same Work controls as local transfers.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTransferCancelledError, getTransferErrorMessage } from "@/hooks/domain/filesystem/transferJobErrors";
import { usePromptStore } from "@/modules/promptStore";
import { useTransferStore } from "@/modules/transferStore";
import { refreshRemoteTransferViews } from "@/modules/remoteTransferRefresh";
import { moveRemoteEntries } from "@/components/remote/remoteMove";
import { matchingDropPaths } from "@/api/fs";
import { resolveDestinationCheck } from "@/lib/moveDestination";
import { createTransferCheck, canRenameInSession, type RemoteFolder, type TransferSource, type TransferDestination } from "@/lib/transferCommand";
import type { TransferMode } from "@/types/fs";
import { useRemoteHosts } from "./remoteHosts";
import { refreshRecovery } from "./remoteRecovery";
import { readRemoteTransferReport, type RemoteTransferNotice, type RemoteTransferReport } from "./remoteTransferReport";

type Request = { kind: "upload"; localPath: string; remoteFolder: string } | { kind: "download"; remotePath: string; localFolder: string } |
  { kind: "remote"; remotePath: string; destProfile: string; destSession: number; remoteFolder: string };
type RemoteSelection = { name: string; isDir: boolean; isSymlink?: boolean; size: number | null; modified: number | null };
let promptTail: Promise<unknown> = Promise.resolve();

// The native queue owns terminal reporting after the transfer command is submitted.
export function reportRemotePreflightEnd(transferId: string, cancelled: boolean) {
  void invoke("remote_transfer_preflight_ended", { transferId, cancelled })
    .catch(error => console.error("Could not report the remote transfer preflight outcome", error));
}

// Conflict and completion prompts from separate drops must not replace each other.
function queuedPrompt<T>(show: () => Promise<T>): Promise<T> {
  const next = promptTail.then(show);
  promptTail = next.catch(() => {});
  return next;
}

function confirmReplacement(paths: string[], destination: string, signal: AbortSignal): Promise<"replace" | "skip" | "cancel"> {
  return queuedPrompt(() => new Promise(resolve => {
    if (signal.aborted) { resolve("cancel"); return; }
    const names = paths.slice(0, 4).join("\n") + (paths.length > 4 ? `\n…and ${paths.length - 4} more` : "");
    const finish = (decision: "replace" | "skip" | "cancel") => {
      signal.removeEventListener("abort", abort);
      resolve(decision);
    };
    const abort = () => { usePromptStore.getState().hidePrompt(prompt); finish("cancel"); };
    const prompt = {
      title: "Items already exist",
      content: `Replace items in ${destination}? Folders are replaced as a whole. Existing items will be kept as backups in the destination.\n\n${names}`,
      confirmLabel: "Replace", cancelLabel: "Cancel",
      actions: [{ label: "Skip existing", variant: "ghost" as const, onClick: () => finish("skip") }],
      onConfirm: () => finish("replace"), onCancel: () => finish("cancel"),
    };
    signal.addEventListener("abort", abort, { once: true });
    usePromptStore.getState().showPrompt(prompt);
  }));
}

// Acknowledgement orders subsequent prompts. Cut reconciliation can finish immediately.
function queueTransferNotice(notice: RemoteTransferNotice) {
  void queuedPrompt(() => new Promise<void>(resolve => usePromptStore.getState().showPrompt({
    ...notice, confirmLabel: "OK", cancelLabel: null, onConfirm: resolve, onCancel: resolve,
  })));
}

async function runRemoteBatch(
  paths: string[],
  remote: RemoteFolder,
  localFolder: string,
  direction: "upload" | "download",
  moving = false,
  options: {
    remoteTarget?: RemoteFolder;
    sourceEntries?: ReadonlyMap<string, RemoteSelection>;
    transferId?: string;
    dropStage?: number;
  } = {},
) {
  const { remoteTarget, sourceEntries, transferId, dropStage } = options;
  if (!paths.length) return [];
  const candidates = paths.map((path): { path: string; request: Request } => ({ path, request: remoteTarget
    ? { kind: "remote", remotePath: path, destProfile: remoteTarget.profileId, destSession: remoteTarget.sessionId, remoteFolder: remoteTarget.path }
    : direction === "upload" ? { kind: "upload", localPath: path, remoteFolder: remote.path }
    : { kind: "download", remotePath: path, localFolder } }));
  const store = useTransferStore.getState();
  const label = moving ? "Move" : remoteTarget ? "Copy" : direction === "upload" ? "Upload" : "Download";
  const fileJob = direction === "upload" ? store.registerFileJob({ id: transferId, label, items: paths, kind: "transfer" }) : undefined;
  const registration = fileJob ?? store.registerJob({ id: transferId, label, items: paths });
  const unlisteners: (() => void)[] = [];
  const promptLifetime = new AbortController();
  let submitted = false;
  const settled = new Set<string>();
  let settleTimer: number | undefined;
  const flushSettled = () => {
    if (settleTimer !== undefined) window.clearTimeout(settleTimer);
    settleTimer = undefined;
    if (!settled.size) return;
    useTransferStore.getState().settleFilePaths(new Map([[registration.id, new Set(settled)]]));
    settled.clear();
  };
  const refresh = (index: number) => {
    const item = candidates[index];
    if (item) {
      if (fileJob) {
        settled.add(item.path);
        settleTimer ??= window.setTimeout(flushSettled, 100);
      }
      refreshRemoteTransferViews({ sourcePath: item.path, remote, localFolder, direction, moving, remoteTarget });
    }
  };
  try {
    unlisteners.push(await listen<{ transferId: string; index: number }>("remote-transfer-batch-item", event => {
      if (event.payload.transferId === registration.id) refresh(event.payload.index);
    }));
    unlisteners.push(await listen<{ transferId: string; indices: number[] }>("remote-transfer-conflicts", event => {
      if (event.payload.transferId !== registration.id) return;
      const conflictingPaths = event.payload.indices.map(index => candidates[index]?.path).filter((path): path is string => Boolean(path));
      void confirmReplacement(conflictingPaths, remoteTarget?.path ?? (direction === "upload" ? remote.path : localFolder), promptLifetime.signal)
        .then(decision => promptLifetime.signal.aborted ? undefined : invoke("remote_transfer_conflict_decision", { transferId: registration.id, decision }))
        .catch(() => { void invoke("cancel_transfer_job", { jobId: registration.id }).catch(() => {}); });
    }));
    const items = candidates.map(({ path, request }) => {
      const selected = sourceEntries?.get(path);
      const expected = selected && { name: selected.name, isDir: selected.isDir, isSymlink: Boolean(selected.isSymlink), size: selected.size, modified: selected.modified };
      return { request, expected };
    });
    submitted = true;
    const report = await invoke<RemoteTransferReport>("remote_transfer_batch", { profileId: remote.profileId, sessionId: remote.sessionId, items, transferId: registration.id, moving, dropStage });
    const details = readRemoteTransferReport(paths, report, moving ? "Move" : "Copy");
    if (details.notice) queueTransferNotice(details.notice);
    return details.movedPaths;
  } catch (error) {
    const cancelled = isTransferCancelledError(error);
    if (!submitted) reportRemotePreflightEnd(registration.id, cancelled);
    if (transferId) store.finishPreflight(transferId, cancelled ? "cancelled" : "failed");
    if (!cancelled) {
      const message = getTransferErrorMessage(error, moving ? "Could not move the items." : "Could not copy the items.");
      queueTransferNotice({ title: moving ? "Move failed" : "Copy failed", content: message });
    }
    return [];
  } finally {
    promptLifetime.abort(); unlisteners.forEach(unlisten => unlisten()); candidates.forEach((_, index) => refresh(index));
    flushSettled(); fileJob?.finish();
    // Any remote transfer can leave journalled staging behind for Work.
    void refreshRecovery();
  }
}

type DispatchOptions = {
  transferId?: string;
  dropStage?: number;
  isCurrent?: () => boolean;
  onReady?: () => void;
  localTransfer?: (paths: string[], destination: string) => unknown;
};

function connected(folder: RemoteFolder) {
  const current = useRemoteHosts.getState().connections[folder.profileId];
  return current?.status === "connected" && current.sessionId === folder.sessionId;
}

// Keep the Work registration for a connecting drop and the native stage for attachments.
export async function dispatchTransfer(source: TransferSource, destination: TransferDestination,
  action: TransferMode, options: DispatchOptions = {}): Promise<string[]> {
  const { transferId, dropStage, localTransfer, isCurrent } = options;
  try {
    const check = createTransferCheck(source)(destination, action);
    if (await resolveDestinationCheck(check, matchingDropPaths)) {
      throw new Error("These items cannot be transferred to this folder.");
    }
    if ((isCurrent && !isCurrent()) || (source.kind === "remote" && !connected(source.folder)) ||
        (typeof destination !== "string" && !connected(destination))) {
      throw new Error("The source or destination changed. Select the folder again.");
    }
  } catch (error) {
    if (transferId) {
      useTransferStore.getState().finishPreflight(transferId, "failed");
      reportRemotePreflightEnd(transferId, false);
    }
    throw error;
  }
  options.onReady?.();
  if (source.kind === "local") {
    if (typeof destination === "string") {
      if (!localTransfer) throw new Error("Local transfer is unavailable.");
      await localTransfer(source.paths, destination);
      return [];
    }
    return runRemoteBatch(source.paths, destination, "", "upload", action === "move", { transferId, dropStage });
  }
  const { entries, folder } = source;
  if (typeof destination !== "string" && canRenameInSession(folder, destination, action)) {
    return moveRemoteEntries(entries, folder.profileId, folder.sessionId, folder.path, destination.path, transferId);
  }
  return runRemoteBatch(entries.map(entry => entry.path), folder, typeof destination === "string" ? destination : "",
    "download", action === "move", { remoteTarget: typeof destination === "string" ? undefined : destination,
      sourceEntries: new Map(entries.map(entry => [entry.path, entry])), transferId });
}
