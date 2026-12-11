// Toolbar, address box and breadcrumb controls for a phone tab.
import { useState } from "react";
import type { DeviceTab } from "@/types/tabs";
import type { LinkedPane } from "@/lib/paneLink";
import { navigateDeviceTab } from "@/lib/deviceNavigation";
import { getNextTrailPath } from "@/lib/pathCrumbs";
import { remoteParent } from "@/lib/remotePaths";
import { openDeviceTab, updateDeviceTab } from "@/modules/deviceTabs";

// Typed paths may use either slash and leave out the leading one.
const normalizeTypedPath = (path: string) => "/" + path.trim().replace(/\\/g, "/").split("/").filter(Boolean).join("/");

export function useDeviceNavigation(tab: DeviceTab | null, pane: LinkedPane) {
  const key = JSON.stringify([tab?.id, tab?.device.path]);
  const [draft, setDraft] = useState({ key: "", path: "" });
  const change = (fn: (current: DeviceTab) => DeviceTab) => {
    if (tab) updateDeviceTab(pane, tab.id, fn);
  };
  const navigate = (path: string) => change(current => navigateDeviceTab(current, { path }));
  const name = tab?.device.deviceName || "Phone";
  const path = draft.key === key ? draft.path : tab?.device.path ?? "";
  const down = tab ? getNextTrailPath(tab.device.path, tab.crumbTrailPath, name) : null;
  return {
    host: name, path, navigate,
    setPath: (value: string) => setDraft({ key, path: value }),
    submit: () => { navigate(normalizeTypedPath(path)); setDraft({ key: "", path: "" }); },
    openTab: (target: string) => { if (tab) openDeviceTab(tab.device, target, pane, { newTab: true }); },
    setSearch: (search: string) => change(current => ({ ...current, search, scrollTop: 0 })),
    refresh: () => change(current => ({ ...current, refreshVersion: (current.refreshVersion ?? 0) + 1 })),
    steps: {
      canGoBack: !!tab?.deviceHistory?.back.length, canGoForward: !!tab?.deviceHistory?.forward.length,
      canGoUp: !!tab && tab.device.path !== "/", canGoDown: !!down,
      onBack: () => change(current => navigateDeviceTab(current, "back")),
      onForward: () => change(current => navigateDeviceTab(current, "forward")),
      onUp: () => { if (tab) navigate(remoteParent(tab.device.path)); },
      onDown: () => { if (down) navigate(down); },
    },
  };
}
