// Load a phone folder, showing the last listing of the same folder while it revalidates.
import { useCallback, useEffect, useState } from "react";
import { listDeviceFolder, type DeviceFolder } from "@/api/devices";
import { toMessage } from "@/lib/fsUtils";
import { RemoteViewCache } from "@/components/remote/remoteViewCache";
import type { DeviceLocation } from "@/types/tabs";

const listings = new RemoteViewCache<DeviceFolder>(32, 16 * 1024 * 1024);

type Result = { request: string; data?: DeviceFolder; error?: string };

export function useDeviceListing(location: DeviceLocation, refreshVersion = 0, onDeviceMoved?: (deviceId: string) => void) {
  const { deviceId, deviceName, path } = location;
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  // The name is part of the key: a replugged phone keeps its name and answers under a new ID.
  const cacheKey = JSON.stringify([deviceName, path]);
  const request = JSON.stringify([deviceId, deviceName, path, generation, refreshVersion]);
  const refresh = useCallback(() => setGeneration(value => value + 1), []);
  useEffect(() => {
    let current = true;
    listDeviceFolder({ id: deviceId, name: deviceName }, path).then(data => {
      if (!current) return;
      const estimatedBytes = data.entries.reduce((bytes, entry) => bytes + 128 + 2 * (entry.name.length + entry.path.length), 128);
      listings.set(cacheKey, data, estimatedBytes);
      setResult({ request, data });
      if (data.deviceId !== deviceId) onDeviceMoved?.(data.deviceId);
    }, cause => {
      if (!current) return;
      listings.delete(cacheKey);
      setResult({ request, error: toMessage(cause, "Couldn't read the phone folder.") });
    });
    // A late answer for a folder the tab has left is ignored; the device finishes it in the background.
    return () => { current = false; };
  }, [deviceId, deviceName, path, cacheKey, request, onDeviceMoved]);
  const settled = result?.request === request ? result : null;
  const cached = settled?.error ? undefined : listings.get(cacheKey);
  return {
    data: settled?.data ?? cached,
    error: settled?.error,
    loading: !settled,
    cachedOnly: !settled && Boolean(cached),
    refresh,
  };
}
