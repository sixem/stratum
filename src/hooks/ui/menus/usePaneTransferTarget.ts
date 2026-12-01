// Keep transfer destinations tied to open, displayed directory views.
import { useLayoutEffect } from "react";
import { create } from "zustand";
import { folderPathKey } from "@/lib/paths";
import type { TransferDestination } from "@/lib/transferCommand";

type Pane = "main" | "bottom";
type PaneDirectory = { kind: "local"; path: string; refresh?: () => Promise<void> };
export type RemotePaneDirectory = { kind: "remote"; tabId: string; path: string; displayedPath: string; profileId: string; sessionId: number; refresh: () => void };
type PaneLocation = PaneDirectory | RemotePaneDirectory;
const usePaneDirectories = create<Partial<Record<Pane, PaneLocation>>>(() => ({}));

// A remote pane registers its actual host and session, never a POSIX path as
// a Windows destination. Identity checks keep old menu actions from retargeting.
export function useRemotePaneDirectory(pane: Pane, location: RemotePaneDirectory | undefined) {
  useLayoutEffect(() => {
    if (!location) return;
    usePaneDirectories.setState({ [pane]: location });
    return () => {
      if (usePaneDirectories.getState()[pane] === location) usePaneDirectories.setState({ [pane]: undefined });
    };
  }, [pane, location]);
}

export function useOtherPaneDirectory(pane: Pane) {
  const otherPane = pane === "main" ? "bottom" : "main";
  return usePaneDirectories(state => state[otherPane]);
}

export function matchesPaneDirectory(pane: Pane, folder: TransferDestination) {
  const current = getPaneDirectory(pane);
  return typeof folder === "string"
    ? current?.kind === "local" && folderPathKey(current.path) === folderPathKey(folder)
    : current?.kind === "remote" && current.profileId === folder.profileId &&
      current.sessionId === folder.sessionId && current.path === folder.path;
}

export function getPaneDirectory(pane: Pane) {
  return usePaneDirectories.getState()[pane];
}

export function useDisplayedRemoteDirectory(pane: Pane, profileId: string | undefined, path: string) {
  return usePaneDirectories(state => {
    const location = state[pane];
    return location?.kind === "remote" && location.profileId === profileId && location.displayedPath === path ? location : undefined;
  });
}

export function useLocalPaneDirectory(pane: Pane, path: string, refresh?: PaneDirectory["refresh"]) {
  useLayoutEffect(() => {
    if (!path) return;
    const directory: PaneDirectory = { kind: "local", path, refresh };
    usePaneDirectories.setState({ [pane]: directory });
    return () => { if (usePaneDirectories.getState()[pane] === directory) usePaneDirectories.setState({ [pane]: undefined }); };
  }, [pane, path, refresh]);
}
