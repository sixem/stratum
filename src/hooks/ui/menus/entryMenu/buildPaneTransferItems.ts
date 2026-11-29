// Use the same destination guard as Quick Move for explicit pane transfers.
import { createMoveDestinationGuard } from "@/lib/moveDestination";
import { getPathName } from "@/lib/paths";
import type { ContextMenuItem } from "@/types";

export type PaneTransfer = {
  destination: string;
  run: (mode: "copy" | "move", paths: string[]) => void;
  copyOnly?: boolean;
  accepts?: (paths: string[]) => boolean;
};

export function paneTransferBlocked(paths: string[], target: PaneTransfer) {
  return target.accepts ? !target.accepts(paths) : createMoveDestinationGuard(paths)(target.destination);
}

export function buildPaneTransferItems(paths: string[], { destination, run, copyOnly }: PaneTransfer, blocked: boolean): ContextMenuItem[] {
  if (blocked || !paths.length) return [];
  const name = getPathName(destination) || destination;
  return [
    {
      id: "entry-copy-to-other-pane",
      label: `Copy to ${name}`,
      tooltip: destination,
      icon: "copy",
      onSelect: () => run("copy", paths),
    },
    ...(!copyOnly ? [{
      id: "entry-move-to-other-pane",
      label: `Move to ${name}`,
      tooltip: destination,
      icon: "paste-into-folder" as const,
      onSelect: () => run("move", paths),
    }] : []),
  ];
}
