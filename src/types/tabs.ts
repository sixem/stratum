import type { ViewMode } from "./view";
import type { SortState } from "./sort";
import type { FixedGridSize } from "@/modules/settings.types";

// Identifies a terminal view and its starting directory. The live process stays in the terminal component.
export type TerminalSession = { key: string; directory: string };
export type TerminalSplit = {
  terminal: TerminalSession;
  folderPercent: number;
  linkDirectory?: boolean;
  terminalFirst?: boolean;
  stacked?: boolean;
};

type TabBase = {
  id: string;
  path: string;
  anchored?: true;
  // Deepest path visited in this tab's current branch for breadcrumb continuation.
  crumbTrailPath: string;
  viewMode: ViewMode;
  mapVisit?: FolderMapVisit;
  gridSize?: FixedGridSize;
  gridAutoColumns?: number;
  scrollTop: number;
  sort: SortState;
  search: string;
};

export type FolderTab = TabBase & { kind: "folder"; split?: TerminalSplit; terminal?: never };
export type TerminalTab = TabBase & { kind: "terminal"; terminal: TerminalSession; split?: never };
// Remote POSIX paths never enter the local path, watcher or transfer pipelines.
export type RemoteLocation = { hostId: string; path: string };
export type RemoteTab = TabBase & {
  kind: "remote";
  remote: RemoteLocation;
  refreshVersion?: number;
  remoteHistory?: TabHistory;
  split?: never;
  terminal?: never;
};
// A phone or other portable device. Its folders are display paths ("/Internal storage/DCIM")
// that never enter the local path, watcher or transfer pipelines. The name finds the
// device again when it reconnects under another ID.
export type DeviceLocation = { deviceId: string; deviceName: string; path: string };
export type DeviceTab = TabBase & {
  kind: "device";
  device: DeviceLocation;
  refreshVersion?: number;
  deviceHistory?: TabHistory;
  split?: never;
  terminal?: never;
};
export type Tab = FolderTab | TerminalTab | RemoteTab | DeviceTab;

// An object identifies one Map visit, even when the adjacent visit has the same path.
export type FolderMapVisit = { path: string; id: string };
export type FolderVisit = string | FolderMapVisit;
export type TabHistory = { back: FolderVisit[]; forward: FolderVisit[] };

export type TabHistoryDirection = keyof TabHistory;
export type NavigationReveal = string | readonly string[];

export type TabTransfer = {
  tab: Tab;
  history?: TabHistory;
  navigation?: {
    path: string;
    sort?: SortState;
    search?: string;
    revealPath?: NavigationReveal;
    resetFilter?: boolean;
  };
};
