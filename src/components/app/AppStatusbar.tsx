// Hosts the status bar shell so layout remains stable.
// The selection size label is computed here from the focused pane's metadata
// source, so metadata loading re-renders only the status bar.
import type { ComponentProps } from "react";
import { StatusBar } from "@/components/navigation/StatusBar";
import { useSelectionStatusLabel, type SelectionStatus } from "@/hooks/domain/metadata/useStatusLabels";

import { useRemoteStatus } from "@/modules/remoteStatus";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import { useUpdateStore } from "@/modules/updateStore";

type AppStatusbarProps = {
  statusBar: Omit<ComponentProps<typeof StatusBar>, "selectionLabel">;
  // Null hides the selection label (start page, folder map, no focused path).
  selection: SelectionStatus | null;
};

export const AppStatusbar = ({ statusBar, selection }: AppStatusbarProps) => {
  const pane = useBottomPaneStore(s => s.open && s.active ? "bottom" : "main");
  const remote = useRemoteStatus(s => s[pane]);
  const update = useUpdateStore(s => s.status);
  // Remote panes report their own labels, so the local selection is not read for them.
  const selectionLabel = useSelectionStatusLabel(remote ? null : selection);
  const current = remote ? { ...remote,
    message: remote.message || statusBar.message,
    level: remote.message ? remote.level : statusBar.level,
  } : { ...statusBar, selectionLabel };
  const updateMessage = update === "checking" ? "Checking for updates" : update === "applying" ? "Applying update" : "";
  const visible = updateMessage && current.level === "idle" && (!current.message || current.message === "Ready")
    ? { ...current, message: updateMessage, level: "loading" as const } : current;
  return (
    <div className="statusbar-shell">
      <StatusBar {...visible} />
    </div>
  );
};
