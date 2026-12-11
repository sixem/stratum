// Menus and shortcuts bind to the same selected entries and displayed destination.
import { useCallback } from "react";
import { toMessage } from "@/lib/fsUtils";
import { getPathName } from "@/lib/paths";
import { createTransferCheck, type TransferAction, type TransferDestination, type TransferSource } from "@/lib/transferCommand";
import { usePromptStore } from "@/modules/promptStore";
import { dispatchTransfer } from "@/modules/remoteTransfer";
import { getPaneDirectory, matchesPaneDirectory } from "@/modules/paneDirectories";
import { useOtherPaneDirectory } from "./usePaneTransferTarget";
import type { PaneTransfer } from "./entryMenu/buildPaneTransferItems";

export function usePaneTransferCommand(pane: "main" | "bottom", folder: TransferDestination,
  select: (paths: string[]) => TransferSource,
  localTransfer?: (action: TransferAction, paths: string[], destination: string) => unknown) {
  const target = useOtherPaneDirectory(pane);
  return useCallback((paths: string[]): PaneTransfer | undefined => {
    if (!folder || !target || !paths.length) return;
    const source = select(paths);
    const destination = target.kind === "local" ? target.path : target;
    const check = createTransferCheck(source);
    const copy = check(destination, "copy");
    const blocked = { copy, move: source.kind === "local" ? copy : check(destination, "move") };
    const other = pane === "main" ? "bottom" : "main";
    const isCurrent = () => matchesPaneDirectory(pane, folder) && matchesPaneDirectory(other, destination);
    return {
      path: target.path, label: source.kind === "remote" ? "other pane" : getPathName(target.path) || target.path,
      blocked,
      run(action) {
        if (blocked[action] === true || !isCurrent()) return false;
        void dispatchTransfer(source, destination, action, {
          isCurrent,
          localTransfer: localTransfer && (async (selected, path) => {
            try { await localTransfer(action, selected, path); }
            finally { if (matchesPaneDirectory(other, path)) await getPaneDirectory(other)?.refresh?.(); }
          }),
        }).catch(error => usePromptStore.getState().showPrompt({
          title: "Pane transfer failed", content: toMessage(error, "Couldn't transfer the selected items."),
          confirmLabel: "OK", cancelLabel: null,
        }));
        return true;
      },
    };
  }, [folder, localTransfer, pane, select, target]);
}
