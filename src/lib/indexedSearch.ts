import type {
  DriveInfo,
  IndexedDriveState,
  IndexedDriveStatus,
  IndexedSearchServiceStatus,
} from "@/types";
import { formatCount } from "./format";
import { normalizePath } from "./paths";

const ACTIVE_DRIVE_STATES = new Set<IndexedDriveState>(["queued", "scanning"]);

export const isVisibleDriveInfo = (info: DriveInfo) => info.total != null && info.free != null;

// Replace one drive's details and keep the rest, as drives answer one at a time.
export const mergeDriveInfo = (current: DriveInfo[] | null, info: DriveInfo) => [
  ...(current ?? []).filter((item) => normalizePath(item.path) !== normalizePath(info.path)),
  info,
];

export const filterVisibleIndexedDriveStatuses = (
  driveInfo: DriveInfo[],
  driveStatuses: IndexedDriveStatus[],
) => {
  const visibleDriveKeys = new Set(
    driveInfo
      .filter(isVisibleDriveInfo)
      .map((info) => normalizePath(info.path))
      .filter((value) => value.length > 0),
  );

  return driveStatuses.filter((status) => visibleDriveKeys.has(normalizePath(status.drivePath)));
};

export const isIndexedDriveActiveState = (
  state: IndexedDriveState | null | undefined,
) => state != null && ACTIVE_DRIVE_STATES.has(state);

// Startup can briefly report a saved snapshot as provisional while the volume is checked.
export const isCheckingIndexedDrive = (state: IndexedDriveState | undefined, checkingIndex: boolean) =>
  checkingIndex && (state === undefined || state === "stale");

export const formatIndexedDriveState = (state: IndexedDriveState) => {
  switch (state) {
    case "queued":
      return "Queued";
    case "scanning":
      return "Indexing";
    case "ready":
      return "Ready";
    case "saved":
      return "Saved index";
    case "excluded":
      return "Excluded";
    case "unsupported":
      return "Unsupported";
    case "unavailable":
      return "Unavailable";
    case "stale":
      return "Stale";
    case "rescanrequired":
      return "Refresh needed";
    case "error":
      return "Error";
    default:
      return "Unknown";
  }
};

export const formatIndexedDriveSummary = (status: IndexedDriveStatus) => {
  const { entryCount } = status;
  if (entryCount == null) return null;
  return `${formatCount(entryCount)} ${entryCount === 1 ? "entry" : "entries"}`;
};

export const formatIndexedSearchServiceState = (
  status: IndexedSearchServiceStatus | null,
) => {
  if (!status) return "Index status unavailable";

  switch (status.state) {
    case "disabled":
      return "Index off";
    case "starting":
      return "Checking index…";
    case "scanning":
      return "Building index";
    case "error":
      return "Index unavailable";
    default:
      return "No indexed entries";
  }
};
