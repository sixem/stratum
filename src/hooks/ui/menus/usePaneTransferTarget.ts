// Keep transfer destinations tied to open, displayed directory views. The
// registry itself lives in modules/paneDirectories.ts; these hooks register a
// view's folder for as long as it is shown.
import { useLayoutEffect } from "react";
import {
  registerPaneDirectory, usePaneDirectories,
  type LocalPaneDirectory, type Pane, type RemotePaneDirectory,
} from "@/modules/paneDirectories";

// A remote pane registers its actual host and session, never a POSIX path as
// a Windows destination. Identity checks keep old menu actions from retargeting.
export function useRemotePaneDirectory(pane: Pane, location: RemotePaneDirectory | undefined) {
  useLayoutEffect(() => {
    if (!location) return;
    return registerPaneDirectory(pane, location);
  }, [pane, location]);
}

export function useOtherPaneDirectory(pane: Pane) {
  const otherPane = pane === "main" ? "bottom" : "main";
  return usePaneDirectories(state => state[otherPane]);
}

export function useDisplayedRemoteDirectory(pane: Pane, profileId: string | undefined, path: string) {
  return usePaneDirectories(state => {
    const location = state[pane];
    return location?.kind === "remote" && location.profileId === profileId && location.displayedPath === path ? location : undefined;
  });
}

export function useLocalPaneDirectory(pane: Pane, path: string, refresh?: LocalPaneDirectory["refresh"]) {
  useLayoutEffect(() => {
    if (!path) return;
    return registerPaneDirectory(pane, { kind: "local", path, refresh });
  }, [pane, path, refresh]);
}
