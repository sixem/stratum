// Startup filesystem bootstrap for places/drives and drive metadata.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  getDrives,
  getPlaces,
  loadDriveInfo,
} from "@/api";
import {
  isVisibleDriveInfo,
  mergeDriveInfo,
  normalizePath,
  toMessage,
} from "@/lib";
import { useSettingsStore } from "@/modules/settings.store";
import { refreshIndexedSearchStatus, refreshIndexedSearchStatusAfterChange, useIndexedSearchStatusStore, watchIndexedSearchStatus } from "@/modules/indexedSearchStatus";
import type { DriveInfo, Place } from "@/types";

// How long the start page waits for drive details before showing the drives.
// A slow drive, such as a network share, fills in its details when it answers.
const DRIVE_INFO_WAIT_MS = 300;

type UseFsBootstrapOptions = {
  reportError: (title: string, message: string) => void;
};

export const useFsBootstrap = ({
  reportError,
}: UseFsBootstrapOptions) => {
  const [places, setPlaces] = useState<Place[]>([]);
  const [placesLoaded, setPlacesLoaded] = useState(false);
  const [listedDrives, setListedDrives] = useState<string[] | null>(null);
  const [driveMetadata, setDriveMetadata] = useState<DriveInfo[] | null>(null);
  const [initialDriveInfoSettled, setInitialDriveInfoSettled] = useState(false);
  const indexedDrives = useIndexedSearchStatusStore(state => state.drives);
  const indexedSearchStatus = useIndexedSearchStatusStore(state => state.service);
  const indexedSearchEnabled = useSettingsStore(state => state.indexedSearchEnabled);
  // Drive letters show right away and each drive's details fill in as it answers.
  // A drive that answers without any space, such as an empty card reader, is hidden.
  const driveInfo = useMemo(() => {
    const statuses = new Map(indexedDrives.map((status) => [normalizePath(status.drivePath), status]));
    const answered = new Map(driveMetadata?.map((info) => [normalizePath(info.path), info]));
    return (listedDrives ?? []).flatMap((path) => {
      const info = answered.get(normalizePath(path));
      if (info && !isVisibleDriveInfo(info)) return [];
      return [{
        ...(info ?? { path, free: null, total: null }),
        indexStatus: statuses.get(normalizePath(path)) ?? null,
      }];
    });
  }, [driveMetadata, indexedDrives, listedDrives]);
  const drives = useMemo(() => driveInfo.map((info) => info.path), [driveInfo]);
  const applyDriveInfo = useCallback((info: DriveInfo) => {
    setDriveMetadata((current) => mergeDriveInfo(current, info));
  }, []);
  const refreshDriveInfo = useCallback(async () => {
    await Promise.allSettled([
      getDrives().then((paths) => {
        setListedDrives(paths);
        return loadDriveInfo(paths, applyDriveInfo);
      }),
      refreshIndexedSearchStatusAfterChange(),
    ]);
  }, [applyDriveInfo]);

  useEffect(() => {
    let active = true;

    void getPlaces().then(
      (items) => { if (active) setPlaces(items); },
      (error) => { if (active) reportError("Couldn't start", `Failed to load places: ${toMessage(error, "unknown error")}`); },
    ).finally(() => { if (active) setPlacesLoaded(true); });
    let waitTimer: number | undefined;
    const settle = () => {
      window.clearTimeout(waitTimer);
      if (active) setInitialDriveInfoSettled(true);
    };
    void getDrives().then(
      (paths) => {
        if (!active) return;
        setListedDrives(paths);
        waitTimer = window.setTimeout(settle, DRIVE_INFO_WAIT_MS);
        return loadDriveInfo(paths, (info) => { if (active) applyDriveInfo(info); }).finally(settle);
      },
      () => {
        if (active) setListedDrives([]);
        settle();
      },
    );
    void refreshIndexedSearchStatus();

    return () => {
      active = false;
      window.clearTimeout(waitTimer);
    };
  }, [applyDriveInfo, reportError]);

  useEffect(() => {
    if (indexedSearchEnabled) return watchIndexedSearchStatus();
  }, [indexedSearchEnabled]);

  return {
    places,
    placesLoaded,
    drives,
    drivesLoaded: listedDrives !== null,
    driveInfoLoaded: initialDriveInfoSettled,
    driveInfo,
    indexedSearchStatus,
    refreshDriveInfo,
  };
};
