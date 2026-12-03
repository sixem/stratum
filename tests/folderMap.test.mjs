// Exercise map limits, branch lifetimes and history independently of the renderer.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH_BATCH, changeBranch, folderPage, layoutMap, mapSnapshot, MAX_SHOWN, nearestInDirection, showEarlier, showMore, typeAheadMatch,
} from "../src/components/explorer/folderMap/model.ts";
import { readMapBranch } from "../src/components/explorer/folderMap/branchReads.ts";
import { navigateRemoteTab } from "../src/lib/remoteNavigation.ts";

test("wide folders retain one window, skip files and clamp a window after deletions", () => {
  const entries = Array.from({ length: 100_000 }, (_, i) => ({
    name: String(i), path: "/" + i, isDir: i % 3 === 0,
  }));
  const branch = { parent: "/", start: 27 * BRANCH_BATCH, size: BRANCH_BATCH };
  const page = folderPage(() => entries, branch);
  assert.equal(page.count, 33_334);
  assert.equal(page.folders.length, BRANCH_BATCH);
  assert.equal(page.folders[0].path, "/" + (27 * BRANCH_BATCH * 3));
  const reduced = folderPage(() => entries.slice(0, 30), branch);
  assert.equal(reduced.folders.length, 10);
  assert.equal(reduced.start, 0);
});

test("a seek centers the window on the first matching name and falls back when nothing matches", () => {
  const names = ["alpha", "Beta", "bravo", "charlie", "delta"];
  const entries = () => names.map(name => ({ name, path: "/" + name, isDir: true }));
  const seek = folderPage(entries, { parent: "/", start: 0, size: 3, seek: "br" });
  assert.deepEqual(seek.folders.map(f => f.name), ["Beta", "bravo", "charlie"]);
  assert.equal(seek.start, 1);
  // Near the end the window shifts back so it stays full.
  const last = folderPage(entries, { parent: "/", start: 0, size: 3, seek: "del" });
  assert.deepEqual(last.folders.map(f => f.name), ["bravo", "charlie", "delta"]);
  assert.equal(last.start, 2);
  // No name starts with the text, so the first name containing it is centered.
  const inner = folderPage(entries, { parent: "/", start: 0, size: 3, seek: "arl" });
  assert.deepEqual(inner.folders.map(f => f.name), ["bravo", "charlie", "delta"]);
  const miss = folderPage(entries, { parent: "/", start: 1, size: 2, seek: "zz" });
  assert.equal(miss.start, 1);
});

test("a seek in a wide folder keeps one window and centers the match", () => {
  const entries = Array.from({ length: 100_000 }, (_, i) => ({ name: "f" + String(i).padStart(6, "0"), path: "/" + i, isDir: true }));
  const page = folderPage(() => entries, { parent: "/", start: 0, size: BRANCH_BATCH, seek: "f054321" });
  assert.equal(page.folders.length, BRANCH_BATCH);
  assert.equal(page.folders[BRANCH_BATCH / 2].name, "f054321");
  assert.equal(page.start, 54_321 - BRANCH_BATCH / 2);
});

test("more and earlier grow a window up to its limit, then slide it", () => {
  const page = (start, length, count) => ({ start, count, folders: Array.from({ length }, (_, i) => ({ name: "", path: "/" + (start + i) })) });
  const branch = { parent: "/", start: 0, size: BRANCH_BATCH };
  assert.deepEqual(showMore(branch, page(0, BRANCH_BATCH, 1000)), { parent: "/", start: 0, size: 2 * BRANCH_BATCH });
  const full = showMore(branch, page(0, MAX_SHOWN, 1000));
  assert.deepEqual(full, { parent: "/", start: BRANCH_BATCH, size: MAX_SHOWN });
  assert.deepEqual(showMore(branch, page(990, 8, 1000)).start + MAX_SHOWN >= 1000, true);
  assert.deepEqual(showEarlier(full, page(BRANCH_BATCH, MAX_SHOWN, 1000)), { parent: "/", start: 0, size: MAX_SHOWN });
});

test("type-ahead matches prefixes and cycles on a repeated letter", () => {
  const folders = ["Data", "Desktop", "docs", "Music"].map(name => ({ name, path: "/" + name }));
  assert.equal(typeAheadMatch(folders, "des")?.name, "Desktop");
  assert.equal(typeAheadMatch(folders, "d", "/Data")?.name, "Desktop");
  assert.equal(typeAheadMatch(folders, "dd", "/docs")?.name, "Data");
  assert.equal(typeAheadMatch(folders, "x"), undefined);
  assert.equal(typeAheadMatch(folders, "des")?.prefix, true);
  // Like the file list, text found inside a name matches when no name starts with it.
  assert.deepEqual(typeAheadMatch(folders, "sic"), { name: "Music", path: "/Music", prefix: false });
  assert.equal(typeAheadMatch(folders, "s"), undefined);
});

test("crowded rings stagger neighbours and show stubs for hidden folders", () => {
  const folders = Array.from({ length: 24 }, (_, i) => ({ name: String(i), path: "/" + i }));
  const nodes = layoutMap({ path: "/", name: "/" }, path => path === "/" ? { folders, start: 10, count: 100 } : undefined);
  const stubs = nodes.filter(n => n.stub);
  assert.deepEqual(stubs.map(n => [n.stub.side, n.stub.hidden]), [["before", 10], ["after", 66]]);
  const distance = n => Math.hypot(n.x / 1.65, n.y);
  const children = nodes.filter(n => n.parent);
  assert.ok(Math.abs(distance(children[0]) - distance(children[1])) > 50);
  assert.ok(Math.abs(distance(children[0]) - distance(children[2])) < 1);
});

test("collapsing or paging removes only that subtree and layout terminates at cycles", () => {
  const initial = new Map([["/", { parent: null, start: 0, size: 24 }]]);
  const a = changeBranch(initial, "/a", { parent: "/", start: 0, size: 16 });
  const b = changeBranch(a, "/b", { parent: "/", start: 0, size: 16 });
  const deep = changeBranch(b, "/a/c", { parent: "/a", start: 0, size: 16 });
  assert.deepEqual([...changeBranch(deep, "/a").keys()], ["/", "/b"]);
  assert.deepEqual([...changeBranch(deep, "/", { parent: null, start: 24, size: 24 }).keys()], ["/"]);
  const pages = { "/": ["/a", "/b"], "/a": ["/a/c"], "/a/c": ["/"] };
  const nodes = layoutMap({ path: "/", name: "/" }, path => pages[path] && ({
    folders: pages[path].map(path => ({ path, name: path })), count: pages[path].length, start: 0,
  }));
  assert.deepEqual(nodes.map(n => n.path), ["/", "/a", "/a/c", "/b"]);
  assert.equal(nodes[0].y, 0);
  assert.ok(nodes[1].y < nodes[3].y);
});

test("root folders surround the center and expanding a branch leaves its siblings in place", () => {
  const paths = Array.from({ length: 8 }, (_, i) => "/" + i);
  const page = names => ({ folders: names.map(path => ({ name: path, path })), start: 0, count: names.length });
  const root = { name: "/", path: "/" };
  const before = layoutMap(root, path => path === "/" ? page(paths) : undefined);
  const after = layoutMap(root, path => path === "/" ? page(paths) : path === "/0" ? page(["/0/a", "/0/b"]) : undefined);
  const coords = nodes => nodes.filter(n => paths.includes(n.path)).map(n => [n.x, n.y]);
  assert.deepEqual(coords(before), coords(after));
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    assert.ok(before.some(n => n.x * x > 10 && n.y * y > 10));
  }
  assert.ok(after.filter(n => n.parent?.path === "/0").every(n => n.y < n.parent.y));
});

test("Back restores the exact Map visit even after browsing its own root", () => {
  const visit = { path: "/a" };
  const remote = { id: "remote", kind: "remote", remote: { hostId: "test", path: "/a" }, mapVisit: visit, viewMode: "list" };
  const state = mapSnapshot(visit);
  state.camera = { x: 155, y: -83, scale: 1.5 };
  for (const path of ["/a", "/a/nested "]) {
    const opened = navigateRemoteTab(remote, { path, intent: "listing" });
    assert.equal(opened.mapVisit, undefined);
    assert.equal(opened.viewMode, "list");
    const back = navigateRemoteTab(opened, "back");
    assert.equal(back.mapVisit, visit);
    assert.equal(mapSnapshot(back.mapVisit), state);
    assert.equal(navigateRemoteTab(back, "forward").remote.path, path);
  }
  assert.notEqual(mapSnapshot({ path: "/a" }), state);
});

test("two active reads share capacity and leaving a queued branch prevents its read", async () => {
  const live = new AbortController(), cancelled = new AbortController();
  const started = [], finish = [];
  const job = (id, signal) => readMapBranch(signal, () => new Promise(resolve => {
    started.push(id); finish.push(resolve);
  }));
  const first = job(1, live.signal), second = job(2, live.signal);
  const third = job(3, cancelled.signal), fourth = job(4, live.signal);
  cancelled.abort();
  await assert.rejects(third, { name: "AbortError" });
  assert.deepEqual(started, [1, 2]);
  finish[0]();
  await first;
  await Promise.resolve();
  assert.deepEqual(started, [1, 2, 4]);
  finish[1](); finish[2]();
  await Promise.all([second, fourth]);
});

test("arrow navigation picks the nearest folder ahead and ignores folders beside it", () => {
  const at = (path, x, y) => ({ path, name: path, x, y });
  const center = at("/", 0, 0);
  const nodes = [center, at("/up", 10, -120), at("/far-up", 0, -300), at("/side", 200, -20), at("/right", 150, 30)];
  assert.equal(nearestInDirection(nodes, center, 0, -1)?.path, "/up");
  assert.equal(nearestInDirection(nodes, center, 1, 0)?.path, "/right");
  assert.equal(nearestInDirection(nodes, center, 0, 1), undefined);
  assert.equal(nearestInDirection(nodes, center, -1, 0), undefined);
});

test("a visit opens on the folder selected in the list, and otherwise keeps how it was left", () => {
  const entries = Array.from({ length: 200 }, (_, i) => ({ name: "f" + String(i).padStart(3, "0"), path: "/r/" + i, isDir: true }));
  const visit = { path: "/r", id: "a" };
  const snapshot = mapSnapshot(visit, "/r/150");
  assert.equal(snapshot.selected, "/r/150");
  const root = snapshot.branches.get("/r");
  const page = folderPage(() => entries, root);
  assert.ok(page.folders.some(folder => folder.path === "/r/150"));
  assert.ok(page.start > 100);
  snapshot.selected = "/r/151";
  assert.equal(mapSnapshot(visit).selected, "/r/151");
  assert.equal(mapSnapshot(visit, "/r/3").selected, "/r/3");
  // A selection that is not among the folders falls back to the start of the list.
  const missing = folderPage(() => entries, mapSnapshot({ path: "/r", id: "b" }, "/r/none").branches.get("/r"));
  assert.equal(missing.start, 0);
});
