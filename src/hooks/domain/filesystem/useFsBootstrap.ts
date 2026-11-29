// Startup filesystem bootstrap for places/drives and drive metadata.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  getDrives,
  getPlaces,
  listDriveInfo,
} from "@/api";
import {
  isVisibleDriveInfo,
  normalizePath,
  toMessage,
} from "@/lib";
import { useSettingsStore } from "@/modules/settings.store";
import { refreshIndexedSearchStatus, refreshIndexedSearchStatusAfterChange, useIndexedSearchStatusStore, watchIndexedSearchStatus } from "@/modules/indexedSearchStatus";
import type { DriveInfo, Place } from "@/types";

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
  // A slow drive or share can delay space and label probes. Show the
  // available drive letters immediately and enrich them as replies arrive.
  const visibleDriveMetadata = useMemo(
    () => driveMetadata?.filter(isVisibleDriveInfo),
    [driveMetadata],
  );
  const drives = useMemo(
    () => visibleDriveMetadata?.map((info) => info.path) ?? listedDrives ?? [],
    [listedDrives, visibleDriveMetadata],
  );
  const driveInfo = useMemo(() => {
    const statuses = new Map(indexedDrives.map((status) => [normalizePath(status.drivePath), status]));
    const info = visibleDriveMetadata ?? drives.map((path) => ({ path, free: null, total: null }));
    return info.map((drive) => ({
      ...drive,
      indexStatus: statuses.get(normalizePath(drive.path)) ?? null,
    }));
  }, [drives, indexedDrives, visibleDriveMetadata]);
  const refreshDriveInfo = useCallback(async () => {
    await Promise.allSettled([
      listDriveInfo().then(setDriveMetadata),
      refreshIndexedSearchStatusAfterChange(),
    ]);
  }, []);

  useEffect(() => {
    let active = true;

    void getPlaces().then(
      (items) => { if (active) setPlaces(items); },
      (error) => { if (active) reportError("Couldn't start", `Failed to load places: ${toMessage(error, "unknown error")}`); },
    ).finally(() => { if (active) setPlacesLoaded(true); });
    void getDrives().then(
      (paths) => { if (active) setListedDrives(paths); },
      () => { if (active) setListedDrives([]); },
    );
    void listDriveInfo().then((info) => {
      if (active) setDriveMetadata((current) => current ?? info);
    }).catch(() => { /* Drive letters remain available. */ })
      .finally(() => { if (active) setInitialDriveInfoSettled(true); });
    void refreshIndexedSearchStatus();

    return () => {
      active = false;
    };
  }, [reportError]);

  useEffect(() => {
    if (indexedSearchEnabled) return watchIndexedSearchStatus();
  }, [indexedSearchEnabled]);

  return {
    places,
    placesLoaded,
    drives,
    drivesLoaded: listedDrives !== null || driveMetadata !== null,
    driveInfoLoaded: driveMetadata !== null || initialDriveInfoSettled,
    driveInfo,
    indexedSearchStatus,
    refreshDriveInfo,
  };
};
