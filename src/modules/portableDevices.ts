// Connected phones and other portable devices, shown beside the drives.
// The app gets no event when a phone is plugged in or switched to File
// transfer, so the list refreshes while a view that shows it is mounted: at
// once, when the window regains focus, and on a slow interval while visible.
import { useEffect } from "react";
import { create } from "zustand";
import { listPortableDevices, type PortableDevice } from "@/api/devices";

export type { PortableDevice } from "@/api/devices";

const REFRESH_INTERVAL_MS = 8000;

export const usePortableDevices = create<{ devices: PortableDevice[]; loaded: boolean }>(() => ({
  devices: [],
  loaded: false,
}));

const sameDevices = (a: PortableDevice[], b: PortableDevice[]) =>
  a.length === b.length && a.every((device, index) => device.id === b[index].id && device.name === b[index].name);

let pending: Promise<void> | null = null;

export function refreshPortableDevices() {
  // Concurrent views share one Shell enumeration.
  pending ??= listPortableDevices().then(devices => {
    const current = usePortableDevices.getState();
    if (!current.loaded || !sameDevices(current.devices, devices)) usePortableDevices.setState({ devices, loaded: true });
  }, () => {
    // A failed enumeration keeps the last known list; the next refresh tries again.
    if (!usePortableDevices.getState().loaded) usePortableDevices.setState({ loaded: true });
  }).finally(() => { pending = null; });
  return pending;
}

let watchers = 0;
let stopWatching: (() => void) | null = null;

function startWatching() {
  const refreshIfVisible = () => {
    if (document.visibilityState === "visible") void refreshPortableDevices();
  };
  const timer = window.setInterval(refreshIfVisible, REFRESH_INTERVAL_MS);
  window.addEventListener("focus", refreshIfVisible);
  document.addEventListener("visibilitychange", refreshIfVisible);
  void refreshPortableDevices();
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", refreshIfVisible);
    document.removeEventListener("visibilitychange", refreshIfVisible);
  };
}

/** Keeps the device list current while the calling component is mounted. */
export function useWatchPortableDevices() {
  useEffect(() => {
    if (watchers++ === 0) stopWatching = startWatching();
    return () => {
      if (--watchers === 0) {
        stopWatching?.();
        stopWatching = null;
      }
    };
  }, []);
  return usePortableDevices(state => state.devices);
}
