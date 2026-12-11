// Restore tab descriptors while leaving PowerShell processes dormant.
import type { DeviceLocation, DeviceTab, FolderTab, RemoteLocation, RemoteTab, Tab, TerminalSession, TerminalSplit, TerminalTab } from "@/types/tabs";

type SavedTabContent = { kind?: unknown; remote?: unknown; device?: unknown; path?: unknown; terminal?: unknown; split?: unknown };
type TabContent = Pick<FolderTab, "kind" | "split"> | Pick<TerminalTab, "kind" | "terminal"> | Pick<RemoteTab, "kind" | "remote">
  | Pick<DeviceTab, "kind" | "device">;
type TabLayout = { tabs: Tab[]; activeTabId: string | null };

export const TERMINAL_SPLIT_MIN = 20;
export const TERMINAL_SPLIT_MAX = 80;
export const clampTerminalSplit = (value: number) => Math.max(TERMINAL_SPLIT_MIN, Math.min(TERMINAL_SPLIT_MAX, value));

const readTerminal = (value: unknown, key: string): TerminalSession | undefined => {
  if (!value || typeof value !== "object" || !("directory" in value)) return;
  const { directory } = value;
  if (typeof directory === "string" && !directory.includes("\0")) return { key, directory };
};

const readSplit = (value: unknown, key: string): TerminalSplit | undefined => {
  if (!value || typeof value !== "object") return;
  const raw = value as Partial<Record<keyof TerminalSplit, unknown>>;
  const terminal = readTerminal(raw.terminal, key);
  if (!terminal) return;
  return {
    terminal,
    folderPercent: typeof raw.folderPercent === "number" && Number.isFinite(raw.folderPercent)
      ? clampTerminalSplit(raw.folderPercent) : 50,
    linkDirectory: raw.linkDirectory === true || undefined,
    terminalFirst: raw.terminalFirst === true || undefined,
    stacked: raw.stacked === true || undefined,
  };
};

export function isRemoteLocation(value: unknown): value is RemoteLocation {
  if (!value || typeof value !== "object" || !("hostId" in value) || !("path" in value)) return false;
  return typeof value.hostId === "string" && value.hostId.length > 0 &&
    typeof value.path === "string" && value.path.startsWith("/") && !value.path.includes("\0");
}

export function isDeviceLocation(value: unknown): value is DeviceLocation {
  if (!value || typeof value !== "object") return false;
  const { deviceId, deviceName, path } = value as Partial<Record<keyof DeviceLocation, unknown>>;
  return typeof deviceId === "string" && deviceId.length > 0 && typeof deviceName === "string" &&
    typeof path === "string" && path.startsWith("/") && !path.includes("\0");
}

export function readTabContent(saved: SavedTabContent, key: string): TabContent | null {
  if (saved.kind === "device") {
    return isDeviceLocation(saved.device) ? { kind: "device", device: {
      deviceId: saved.device.deviceId, deviceName: saved.device.deviceName, path: saved.device.path } } : null;
  }
  if (saved.kind === "remote") {
    return isRemoteLocation(saved.remote) ? { kind: "remote", remote: { hostId: saved.remote.hostId, path: saved.remote.path } } : null;
  }
  // Older sessions inferred a terminal from its descriptor and empty path.
  if (saved.kind === "terminal" || (saved.kind === undefined && saved.path === "" && saved.terminal !== undefined)) {
    const terminal = readTerminal(saved.terminal, key);
    return terminal ? { kind: "terminal", terminal } : null;
  }
  const split = typeof saved.path === "string" && saved.path.trim() ? readSplit(saved.split, key) : undefined;
  return { kind: "folder", split };
}

export function selectRestoredFolder(layout: TabLayout): TabLayout {
  const { tabs, activeTabId } = layout;
  if (!tabs.length) return layout;
  const active = tabs.find(tab => tab.id === activeTabId);
  if (active?.kind === "remote" || active?.kind === "device" || (active?.kind === "folder" && !active.split)) return layout;

  const folder = tabs.find(tab => tab.kind === "folder" && !tab.split);
  // With only dormant terminals, show Start without adding a tab to the layout.
  return { tabs, activeTabId: folder?.id ?? null };
}
