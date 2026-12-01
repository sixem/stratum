// Map a pointer hit to the same destination and transfer mode used by pane commands.
import type { DropTarget } from "../../lib/dropTarget.ts";
import type { createTransferCheck, RemoteFolder } from "../../lib/transferCommand.ts";
import type { RemoteTabTarget } from "../../modules/remoteTabDrop.ts";
import { remoteDragAction } from "./remoteDragFeedback.ts";

type Pane = "main" | "bottom";
type PaneLocation = { kind: "local"; path: string } | ({ kind: "remote" } & RemoteFolder);
type Modifiers = { ctrlKey: boolean; shiftKey: boolean; altKey: boolean };
type Drop = { target: DropTarget; mode: "copy" | "move" } & (
  | { destination: string | RemoteFolder }
  | { tab: RemoteTabTarget }
);

export function resolveRemoteDrop(
  target: DropTarget | null,
  pane: Pane,
  location: PaneLocation | undefined,
  modifiers: Modifiers,
  blocked: ReturnType<typeof createTransferCheck>,
  tab?: RemoteTabTarget,
): Drop | null {
  const mode = remoteDragAction(target, modifiers);
  if (!target || target.kind === "tab-submenu" || mode === "unavailable") return null;
  if (target.kind === "remote-tab") {
    if (!target.profileId || !tab) return null;
    const destination = { profileId: target.profileId, sessionId: tab.sessionId, path: tab.resolvedPath ?? tab.path };
    if (blocked(destination, mode)) return null;
    // A disconnected tab connects on release. A connected one must keep the session shown on hover.
    return { target, mode, tab };
  }
  let destination: string | RemoteFolder;
  if (target.kind === "remote-pane" || target.kind === "remote-entry" || target.kind === "remote-crumb") {
    if (!target.pane || location?.kind !== "remote") return null;
    if (target.kind === "remote-crumb" && (target.profileId !== location.profileId || target.sessionId !== location.sessionId)) return null;
    if (target.kind === "remote-pane" && (target.pane === pane || target.path !== location.path)) return null;
    destination = { profileId: location.profileId, sessionId: location.sessionId, path: target.path };
  } else {
    const localTab = target.kind === "tab" || target.kind === "tab-destination";
    const sidebar = target.kind === "entry" && !target.pane;
    if (!localTab && !sidebar && (!target.pane || target.pane === pane || location?.kind !== "local")) return null;
    destination = target.path;
  }
  return blocked(destination, mode) ? null : { target, mode, destination };
}
