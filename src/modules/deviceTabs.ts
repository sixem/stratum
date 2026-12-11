// Open and update phone tabs. Like remote tabs, they keep their own location
// and history and never touch Windows path handling.
import type { DeviceLocation, DeviceTab } from "@/types/tabs";
import type { LinkedPane } from "@/lib/paneLink";
import { firstUnanchoredTabIndex } from "@/lib/tabAnchors";
import { createSessionTab, getPaneSessionStore } from "./sessionStore";
import { useSettingsStore } from "./settings.store";
import { setBottomPaneActive } from "./bottomPaneStore";

export function openDeviceTab(device: Omit<DeviceLocation, "path">, path: string, pane: LinkedPane, options: { newTab?: boolean } = {}) {
  const store = getPaneSessionStore(pane).getState();
  const current = store.tabs.findIndex(t => t.id === store.activeTabId);
  const active = store.tabs[current];
  const location = { deviceId: device.deviceId, deviceName: device.deviceName, path };
  // Opening a phone from a blank new tab turns that tab into the phone tab.
  const replaceBlank = !options.newTab && active?.kind === "folder" && !active.path.trim() && !active.split && !active.anchored;
  const base = createSessionTab("", { sort: active?.sort });
  const tab: DeviceTab = { ...base, kind: "device", split: undefined, crumbTrailPath: path, device: location };
  const position = current < 0 ? store.tabs.length : Math.max(current + 1, firstUnanchoredTabIndex(store.tabs));
  const tabs = store.tabs.slice();
  if (replaceBlank) tabs.splice(current, 1, tab);
  else tabs.splice(position, 0, tab);
  store.updateSession({ tabs, activeTabId: tab.id });
  setBottomPaneActive(pane === "bottom");
  return tab.id;
}

export function updateDeviceTab(pane: LinkedPane, id: string, change: (tab: DeviceTab) => DeviceTab) {
  getPaneSessionStore(pane).getState().setTabs(tabs => tabs.map(tab => {
    if (tab.id !== id || tab.kind !== "device") return tab;
    const next = change(tab);
    // Like folder tabs, a new location clears the filter unless the user keeps it.
    return next.device.path !== tab.device.path && !useSettingsStore.getState().keepFilterOnNavigation
      ? { ...next, search: "" } : next;
  }));
}
