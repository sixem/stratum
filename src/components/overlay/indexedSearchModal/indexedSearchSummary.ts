// Sums up the index's state for the search modal: whether results can be
// expected yet, any error to show, and the footer's status line.
import { formatCount, formatIndexedSearchServiceState, isIndexedDriveActiveState } from "@/lib";
import type { IndexedDriveStatus, IndexedSearchServiceStatus } from "@/types";

export type IndexedSearchSummary = {
  // Still loading the status, or the service is starting.
  checkingIndex: boolean;
  // No drive is searchable yet, but one is being checked or built.
  catalogPending: boolean;
  indexError: string | null;
  serviceMetaLabel: string;
};

export const summarizeIndexedSearch = (
  serviceStatus: IndexedSearchServiceStatus | null,
  driveStatuses: readonly IndexedDriveStatus[],
  statusLoading: boolean,
  statusError: string | null,
): IndexedSearchSummary => {
  const hasSavedDrive = driveStatuses.some(({ state }) => state === "saved" || state === "ready");
  const hasSearchableDrive = (serviceStatus?.searchableDriveCount ?? Number(hasSavedDrive)) > 0;
  const checkingIndex = statusLoading || serviceStatus?.state === "starting";
  const buildingIndex = serviceStatus?.state === "scanning" || driveStatuses.some(
    ({ state }) => isIndexedDriveActiveState(state) || state === "rescanrequired",
  );
  const indexUnavailable = serviceStatus?.state === "disabled" || serviceStatus?.state === "error";
  const catalogPending = !indexUnavailable && !hasSearchableDrive && (checkingIndex || buildingIndex);

  const totalIndexedEntries = driveStatuses.reduce(
    (total, status) => total + Math.max(0, status.entryCount ?? 0),
    0,
  );
  const serviceError = serviceStatus?.state === "error"
    ? serviceStatus.activityLabel?.trim() || "Indexed search is unavailable."
    : null;
  const serviceMetaLabel =
    indexUnavailable
      ? formatIndexedSearchServiceState(serviceStatus)
      : catalogPending
        ? checkingIndex ? "Checking index…" : "Building index"
        : totalIndexedEntries > 0
          ? `${formatCount(totalIndexedEntries)} indexed entries`
          : hasSearchableDrive || hasSavedDrive
            ? "Index ready"
            : formatIndexedSearchServiceState(serviceStatus);

  return { checkingIndex, catalogPending, indexError: statusError ?? serviceError, serviceMetaLabel };
};
