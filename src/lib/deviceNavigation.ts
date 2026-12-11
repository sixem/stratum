// Device folder history works like remote tabs: display paths are case sensitive
// and kept exactly as the device names them. Device tabs have no Folder Map.
import type { DeviceTab } from "@/types/tabs";
import { stepLocationHistory } from "./locationHistory.ts";

export function navigateDeviceTab(tab: DeviceTab, destination: { path: string } | "back" | "forward", offset = 0, expectedPath?: string): DeviceTab {
  const step = stepLocationHistory(
    { path: tab.device.path, history: tab.deviceHistory, crumbTrailPath: tab.crumbTrailPath },
    destination, offset, expectedPath);
  if (!step) return tab;
  return { ...tab, device: { ...tab.device, path: step.path }, deviceHistory: step.history, scrollTop: 0,
    crumbTrailPath: step.crumbTrailPath };
}
