// Both panes expose the same command IDs, shortcuts and availability in their menus.
import type { DestinationCheck } from "@/lib/moveDestination";
import type { TransferAction } from "@/lib/transferCommand";
import type { ContextMenuItem } from "@/types";

export type PaneTransfer = {
  path: string;
  label: string;
  blocked: Record<TransferAction, DestinationCheck>;
  run: (action: TransferAction) => boolean;
};

export function buildPaneTransferItems(command: PaneTransfer | undefined,
  blocked = (action: TransferAction) => Boolean(command?.blocked[action])): ContextMenuItem[] {
  if (!command) return [];
  return (["copy", "move"] as const).flatMap(action => blocked(action) ? [] : [{
    id: `entry-${action}-to-other-pane`,
    label: `${action === "copy" ? "Copy" : "Move"} to ${command.label}`,
    tooltip: command.path,
    icon: action === "copy" ? "copy" : "paste-into-folder",
    onSelect: () => { command.run(action); },
  }]);
}
