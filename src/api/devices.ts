// Phones and other portable devices (MTP), browsed read-only through the Windows Shell.
import { invoke } from "@tauri-apps/api/core";
import type { DragOutcome } from "./drag";

export type PortableDevice = { id: string; name: string };
// How a tab refers to a device: the name finds it again under a new ID after a replug.
export type DeviceRef = { id: string; name: string };

export type DeviceEntry = {
  name: string;
  // A display path such as "/Internal storage/DCIM/photo.jpg".
  path: string;
  isDir: boolean;
  size: number | null;
  modified: number | null;
};

export type DeviceFolder = {
  // The ID the device answered under, which differs from the request after a replug.
  deviceId: string;
  path: string;
  entries: DeviceEntry[];
  omittedEntries: number;
};

export const listPortableDevices = () => invoke<PortableDevice[]>("list_portable_devices");

export const listDeviceFolder = (device: DeviceRef, path: string) =>
  invoke<DeviceFolder>("list_device_folder", { device, path });

// Puts the items on the Windows clipboard as a copy; Paste reads them from the device.
export const copyDeviceItems = (device: DeviceRef, paths: string[]) =>
  invoke<void>("copy_device_items", { device, paths });

export const startDeviceDrag = (device: DeviceRef, paths: string[], id: number) =>
  invoke<DragOutcome>("start_device_drag", { device, paths, id });

// Windows copies the file to a temporary folder and opens it with its default app.
export const openDeviceItem = (device: DeviceRef, path: string) =>
  invoke<void>("open_device_item", { device, path });
