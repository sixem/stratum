// Queue same-host renames together so Work can pause or cancel between items.
import { transferRemoteFile } from "@/api/remotes";
import { isTransferCancelledError, getTransferErrorMessage } from "@/lib/transferJobErrors";
import { usePromptStore } from "@/modules/promptStore";
import { useTransferStore } from "@/modules/transferStore";
import { refreshRemoteTransferDirectory } from "@/modules/remoteTransferRefresh";
import { readRemoteTransferReport } from "@/modules/remoteTransferReport";
import type { RemoteEntry } from "@/types/remote";

export async function moveRemoteEntries(entries: readonly RemoteEntry[], profileId: string, sessionId: number, parent: string, destination: string, transferId?: string) {
  if (!entries.length) return [];
  const paths = entries.map(entry => entry.path);
  const registration = useTransferStore.getState().registerJob({ id: transferId, label: "Move remote items", items: paths });
  try {
    const report = await transferRemoteFile({ profileId, sessionId }, registration.id, { kind: "rename", parent, destination, entries });
    const { movedPaths, notice } = readRemoteTransferReport(paths, report, "Move");
    if (notice) usePromptStore.getState().showPrompt({ ...notice, confirmLabel: "OK", cancelLabel: null });
    return movedPaths;
  } catch (error) {
    const cancelled = isTransferCancelledError(error);
    if (transferId) useTransferStore.getState().finishPreflight(transferId, cancelled ? "cancelled" : "failed");
    if (!cancelled) {
      usePromptStore.getState().showPrompt({ title: "Move failed",
        content: getTransferErrorMessage(error, "Couldn't move the selected items."), confirmLabel: "OK", cancelLabel: null });
    }
    return [];
  } finally {
    refreshRemoteTransferDirectory({ profileId, sessionId, path: parent });
    refreshRemoteTransferDirectory({ profileId, sessionId, path: destination });
  }
}
