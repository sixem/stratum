import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createServer } from "vite";

test("pins and recent destinations retain case-distinct folders through reload and backup restore", async t => {
  const upper = "C:\\work\\Src", lower = "C:\\work\\src", variant = "c:/work/Src/";
  const alias = "Z:\\alias", relative = "C:", root = "C:\\";
  const first = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "First", destination: "alice@first", startPath: "" };
  const second = { ...first, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Second", destination: "alice@second" };
  const remote = { hostId: first.id, path: "/work/Src" };
  const values = new Map([
    ["stratum.places", JSON.stringify({ version: 1, initialized: true, places:
      [upper, lower, variant].map(path => ({ path, pinned: true, name: path })) })],
    ["stratum.recent-moves", JSON.stringify([[null, [upper, lower, variant, alias, relative, root]]])],
  ]);
  const storage = globalThis.localStorage, document = globalThis.document;
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  globalThis.document = { querySelector: () => null };
  t.after(() => {
    if (storage === undefined) delete globalThis.localStorage; else globalThis.localStorage = storage;
    if (document === undefined) delete globalThis.document; else globalThis.document = document;
  });
  const server = await createServer({
    configFile: false, logLevel: "silent", appType: "custom",
    resolve: { alias: { "@": resolve("src") } },
    server: { middlewareMode: true, watch: { ignored: ["**"] } },
  });
  t.after(() => server.close());
  const { usePlacesStore } = await server.ssrLoadModule("/src/modules/placesStore.ts");
  const { getRecentMoveHistory, recordMoveDestination, clearMoveDestinations } = await server.ssrLoadModule("/src/modules/recentMoveStore.ts");
  const { useSettingsStore } = await server.ssrLoadModule("/src/modules/settings.store.ts");
  const { useRemoteHosts } = await server.ssrLoadModule("/src/modules/remoteHosts.ts");
  const { captureStratumBackup, applyStratumBackup } = await server.ssrLoadModule("/src/modules/backup/profile.ts");
  const { readStratumBackup } = await server.ssrLoadModule("/src/modules/backup/schema.ts");
  const pins = () => usePlacesStore.getState().places.map(({ path, hostId, pinColor }) => [hostId, path, pinColor]);

  assert.deepEqual(pins(), [[undefined, upper, undefined], [undefined, lower, undefined]]);
  assert.deepEqual(getRecentMoveHistory().get(null), [upper, lower, alias, relative, root]);
  const places = usePlacesStore.getState();
  places.setPinColor(variant, "#012abc");
  places.removePlace(lower);
  places.addPlace(lower, "Lower", { pinned: true });
  places.reorderPinnedPlace(lower, upper, "before");
  for (const location of [relative, root, alias, remote, { ...remote, path: "/work/src" }, { ...remote, hostId: second.id }]) {
    places.addPlace(location, undefined, { pinned: true });
  }
  const expected = [
    [undefined, lower, undefined], [undefined, upper, "#012abc"], [undefined, relative, undefined],
    [undefined, root, undefined], [undefined, alias, undefined], [first.id, remote.path, undefined],
    [first.id, "/work/src", undefined], [second.id, remote.path, undefined],
  ];
  assert.deepEqual(pins(), expected);
  useSettingsStore.setState({ rememberMoveDestinations: true });
  recordMoveDestination(null, lower);
  recordMoveDestination(null, variant);
  const recent = [variant, lower, alias, relative, root];
  assert.deepEqual(getRecentMoveHistory().get(null), recent);
  assert.deepEqual(JSON.parse(values.get("stratum.recent-moves")), [[null, recent]]);

  useRemoteHosts.setState({ profiles: [first, second] });
  const backup = captureStratumBackup("full", new Set());
  backup.profile.unnamedRecentMoves = [...backup.profile.unnamedRecentMoves, upper];
  usePlacesStore.setState({ places: [] });
  clearMoveDestinations(null);
  applyStratumBackup(readStratumBackup(JSON.stringify(backup)), {
    conflicts: "copies", restorePreferences: true, openSession: true,
  });
  assert.deepEqual(pins(), expected);
  assert.deepEqual(getRecentMoveHistory().get(null), recent);
});
