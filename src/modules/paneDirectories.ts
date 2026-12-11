// The folder each pane is showing, so transfers, drops and menu actions can
// target the other pane. Views register their folder through the hooks in
// hooks/ui/menus/usePaneTransferTarget.ts.
import { create } from "zustand";
import { folderPathKey } from "@/lib/paths";
import type { TransferDestination } from "@/lib/transferCommand";

export type Pane = "main" | "bottom";
export type LocalPaneDirectory = { kind: "local"; path: string; refresh?: () => Promise<void> };
export type RemotePaneDirectory = { kind: "remote"; tabId: string; path: string; displayedPath: string; profileId: string; sessionId: number; refresh: () => void };
export type PaneLocation = LocalPaneDirectory | RemotePaneDirectory;

export const usePaneDirectories = create<Partial<Record<Pane, PaneLocation>>>(() => ({}));

// Registers a pane's folder and returns the cleanup. The cleanup only clears the
// pane while it still shows this registration, so a newer view is never undone.
export function registerPaneDirectory(pane: Pane, location: PaneLocation) {
  usePaneDirectories.setState({ [pane]: location });
  return () => {
    if (usePaneDirectories.getState()[pane] === location) usePaneDirectories.setState({ [pane]: undefined });
  };
}

export function getPaneDirectory(pane: Pane) {
  return usePaneDirectories.getState()[pane];
}

export function matchesPaneDirectory(pane: Pane, folder: TransferDestination) {
  const current = getPaneDirectory(pane);
  return typeof folder === "string"
    ? current?.kind === "local" && folderPathKey(current.path) === folderPathKey(folder)
    : current?.kind === "remote" && current.profileId === folder.profileId &&
      current.sessionId === folder.sessionId && current.path === folder.path;
}
