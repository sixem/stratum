import test from "node:test";
import assert from "node:assert/strict";
import { readTabContent, selectRestoredFolder } from "../src/lib/tabRestore.ts";
import { navigateDeviceTab } from "../src/lib/deviceNavigation.ts";
import { mapTabLocations } from "../src/lib/tabLocations.ts";

const device = { deviceId: "::{20D04FE0}\\\\?\\usb#phone", deviceName: "Alvin's S24", path: "/Internal storage" };
const phone = { id: "phone", kind: "device", path: "", crumbTrailPath: device.path, device, scrollTop: 120 };

test("phone folder navigation keeps literal names, history and the device", () => {
  const camera = navigateDeviceTab(phone, { path: "/Internal storage/DCIM/Camera " });
  assert.equal(camera.path, "");
  assert.deepEqual(camera.device, { ...device, path: "/Internal storage/DCIM/Camera " });
  assert.equal(camera.scrollTop, 0);
  const back = navigateDeviceTab(camera, "back");
  assert.deepEqual(back.device, device);
  assert.deepEqual(navigateDeviceTab(back, "forward").device, camera.device);
  assert.equal(navigateDeviceTab(camera, { path: camera.device.path }), camera);
  assert.equal(navigateDeviceTab(camera, { path: "C:\\Users" }), camera);
});

test("ascending keeps the phone breadcrumb trail", () => {
  const deep = navigateDeviceTab(phone, { path: "/Internal storage/DCIM/Camera" });
  const up = navigateDeviceTab(deep, { path: "/Internal storage" });
  assert.equal(up.crumbTrailPath, "/Internal storage/DCIM/Camera");
  assert.equal(navigateDeviceTab(up, { path: "/Internal storage/Music" }).crumbTrailPath, "/Internal storage/Music");
});

test("saved phone tabs restore and never take part in Windows path remaps", () => {
  assert.deepEqual(readTabContent(phone, phone.id), { kind: "device", device });
  assert.equal(readTabContent({ kind: "device", device: { ...device, path: "relative" } }, "x"), null);
  assert.equal(readTabContent({ kind: "device", device: { path: "/" } }, "x"), null);
  assert.equal(selectRestoredFolder({ tabs: [phone], activeTabId: phone.id }).activeTabId, phone.id);
  assert.equal(mapTabLocations(phone, () => assert.fail("Windows path remap")), phone);
});
