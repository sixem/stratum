// Apply the startup preference before React opens the first folder.
import { captureWorkspaceLayout } from "@/modules/captureWorkspaceLayout";
import { createSessionTab } from "./sessionStore";
import { useSettingsStore } from "./settings.store";
import { switchWorkspace, useWorkspaceStore } from "./workspaceStore";

// Set by the crash screen when saved tabs may be what fails to render. It lives in
// sessionStorage, so it survives the reload but never reaches a later launch.
const FRESH_START_ONCE_KEY = "stratum.startup.freshOnce";

export const requestFreshStartOnce = () => {
  try {
    globalThis.sessionStorage.setItem(FRESH_START_ONCE_KEY, "1");
  } catch {
    // Without storage the reload restores the session as usual.
  }
};

const takeFreshStartRequest = () => {
  try {
    const requested = globalThis.sessionStorage.getItem(FRESH_START_ONCE_KEY) === "1";
    globalThis.sessionStorage.removeItem(FRESH_START_ONCE_KEY);
    return requested;
  } catch {
    return false;
  }
};

export const applyStartupSession = () => {
  const { startupMode: savedMode, startupWorkspaceId } = useSettingsStore.getState();
  // A requested fresh start opens Start browsing; the old tabs stay under Previous session.
  const startupMode = takeFreshStartRequest() ? "start" : savedMode;
  if (startupMode === "resume") return;

  const { activeId, workspaces, drafts } = useWorkspaceStore.getState();
  if (startupMode === "workspace") {
    const saved = workspaces.find(({ id }) => id === startupWorkspaceId);
    if (!saved || saved.id === activeId) return;
    // Use the same draft that a manual switch from the workspace picker opens.
    const target = drafts.find(({ id }) => id === saved.id) ?? saved;
    switchWorkspace(target, captureWorkspaceLayout());
    return;
  }

  const outgoing = captureWorkspaceLayout();
  const firstTab = outgoing.main.tabs[0];
  if (!activeId && !outgoing.pane.open && !outgoing.bottom.tabs.length &&
    outgoing.main.tabs.length <= 1 && (!firstTab || firstTab.kind === "folder") && !firstTab?.path.trim() && !firstTab?.anchored) return;

  const tab = createSessionTab("");
  // Keep places and recent locations available on the Start browsing screen.
  // The old tabs and split layout remain reachable from Previous session.
  switchWorkspace({
    id: null,
    layout: {
      ...outgoing,
      main: { ...outgoing.main, tabs: [tab], activeTabId: tab.id },
      bottom: { ...outgoing.bottom, tabs: [], activeTabId: null },
      pane: { ...outgoing.pane, open: false, active: false, link: null },
    },
  }, outgoing);
};
