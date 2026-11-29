// Share index status while refreshing drive capacity independently.
import { useCallback, useEffect, useRef, useState } from "react";

import { listDriveInfo, nudgeIndexedSearch, rebuildIndexedDrive } from "@/api";
import { toMessage } from "@/lib";
import { refreshIndexedSearchStatusAfterChange, useIndexedSearchStatusStore, watchIndexedSearchStatus } from "@/modules/indexedSearchStatus";
import type { DriveInfo } from "@/types";
import { INDEXED_SEARCH_DRIVE_INFO_REFRESH_MS } from "./indexedSearchModalConfig";

// Schedule the next poll only after the current request settles.
const startPolling = (
  interval: number,
  refresh: (signal: AbortSignal) => Promise<void>,
) => {
  const abort = new AbortController();
  let timer: number | undefined;

  const poll = async () => {
    await refresh(abort.signal);
    if (!abort.signal.aborted) timer = window.setTimeout(poll, interval);
  };

  void poll();
  return () => {
    abort.abort();
    window.clearTimeout(timer);
  };
};

export const useIndexedSearchStatus = (open: boolean) => {
  const serviceStatus = useIndexedSearchStatusStore(state => state.service);
  const driveStatuses = useIndexedSearchStatusStore(state => state.drives);
  const statusLoading = useIndexedSearchStatusStore(state => !state.loaded);
  const statusError = useIndexedSearchStatusStore(state => state.error);
  const [visibleDriveInfo, setVisibleDriveInfo] = useState<DriveInfo[] | null>(null);
  const [rebuildError, setRebuildError] = useState<string | null>(null);
  const [rebuildingDrivePath, setRebuildingDrivePath] = useState<string | null>(null);
  const pendingDriveInfo = useRef<Promise<DriveInfo[]> | null>(null);

  // A mount change also changes the drive state or the start of that state.
  const driveMounts = driveStatuses
    .map(({ drivePath, filesystem, startedAt, state }) =>
      `${drivePath}:${filesystem ?? ""}:${startedAt ?? 0}:${state}`,
    )
    .join("\n");

  useEffect(() => {
    if (!open) return;
    let active = true;
    const stop = watchIndexedSearchStatus(true);
    void nudgeIndexedSearch().then(() => {
      if (active) return refreshIndexedSearchStatusAfterChange();
    }).catch(() => {});
    return () => { active = false; stop(); };
  }, [open]);

  useEffect(() => {
    if (open) return;

    setVisibleDriveInfo(null);
    setRebuildError(null);
    setRebuildingDrivePath(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;

    // Volume labels and free space are independent of the catalog revision.
    // Refresh them on reopen and mount changes without delaying catalog polls.
    return startPolling(INDEXED_SEARCH_DRIVE_INFO_REFRESH_MS, async (signal) => {
      const request = (pendingDriveInfo.current ??= Promise.resolve().then(listDriveInfo));
      try {
        const info = await request;
        if (!signal.aborted) setVisibleDriveInfo(info);
      } catch {
        // Keep the last drive details while a volume is temporarily unavailable.
      } finally {
        if (pendingDriveInfo.current === request) pendingDriveInfo.current = null;
      }
    });
  }, [driveMounts, open]);

  const handleRebuildDrive = useCallback(async (drivePath: string) => {
    setRebuildingDrivePath(drivePath);
    setRebuildError(null);
    try {
      await rebuildIndexedDrive(drivePath);
      await refreshIndexedSearchStatusAfterChange();
    } catch (error) {
      setRebuildError(toMessage(error, "Couldn't start refreshing the index."));
    } finally {
      setRebuildingDrivePath(null);
    }
  }, []);

  return {
    driveStatuses,
    handleRebuildDrive,
    rebuildingDrivePath,
    serviceStatus,
    statusError: open ? rebuildError ?? statusError : null,
    statusLoading: !open || statusLoading,
    visibleDriveInfo,
  };
};
