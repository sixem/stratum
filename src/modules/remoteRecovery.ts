// SQLite owns recovery records. This projection is shared by Work and reconnect warnings.
import { acknowledgeRemoteRecovery, finishInterruptedRemoteTransfers, listRemoteRecovery, type RemoteRecoveryAction, type RemoteRecoveryDetail } from "@/api/remotes";
import { create } from "zustand";
import { toMessage } from "@/lib/fsUtils";
import { remoteParent } from "@/lib/remotePaths";
import { remoteDirectoryChanged } from "./remoteDirectoryChanges";
import { usePromptStore } from "./promptStore";

export type RecoveryAction = RemoteRecoveryAction;
export type RecoveryDetail = RemoteRecoveryDetail;
export const useRecovery = create<{ details: RecoveryDetail[]; error: string }>(() => ({ details: [], error: "" }));
let generation = 0;
export async function refreshRecovery() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const request = ++generation;
  try {
    const details = await listRemoteRecovery();
    if (request === generation) useRecovery.setState({ details, error: "" });
  } catch (error) {
    if (request === generation) useRecovery.setState({ error: toMessage(error, "Couldn't read the recovery journal.") });
  }
}

export async function acknowledgeRecovery(detail: RecoveryDetail) {
  try {
    await acknowledgeRemoteRecovery(detail);
  } finally {
    await refreshRecovery();
  }
}

// A retry started from Work already shows the remaining items there, so it skips the pointer to Work.
export async function checkInterruptedOperations(profileId: string, sessionId: number, host: string, { fromWork = false } = {}) {
  try {
    const { restored, warnings } = await finishInterruptedRemoteTransfers({ profileId, sessionId });
    for (const path of restored) remoteDirectoryChanged({ profileId, sessionId, path: remoteParent(path) });
    if (warnings.length) usePromptStore.getState().showPrompt({
      title: `Interrupted operations on ${host}`,
      content: (fromWork ? warnings : [...warnings, "Review remaining locations in Work."]).join("\n\n"),
      confirmLabel: "Close", cancelLabel: null, queued: true, blocking: true,
    });
  } finally {
    await refreshRecovery();
  }
}
