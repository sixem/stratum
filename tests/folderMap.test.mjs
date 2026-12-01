// Exercise map limits, branch lifetimes and history independently of the renderer.
import test from "node:test";
import assert from "node:assert/strict";
import { changeBranch, folderPage, layoutMap, mapSnapshot, PAGE_SIZE } from "../src/components/explorer/folderMap/model.ts";
import { readMapBranch } from "../src/components/explorer/folderMap/branchReads.ts";
import { navigateRemoteTab } from "../src/lib/remoteNavigation.ts";

test("wide folders retain one page, skip files and clamp a page after deletions", () => {
  const entries = Array.from({ length: 100_000 }, (_, i) => ({
    name: String(i), path: "/" + i, isDir: i % 3 === 0,
  }));
  const page = folderPage(entries, 27);
  assert.equal(page.count, 33_334);
  assert.equal(page.folders.length, PAGE_SIZE);
  assert.equal(page.folders[0].path, "/" + (27 * PAGE_SIZE * 3));
  const reduced = folderPage(entries.slice(0, 30), 27);
  assert.deepEqual(reduced.folders.map(x => x.path), ["/24", "/27"]);
  assert.equal(reduced.index, 1);
});

test("collapsing or paging removes only that subtree and layout terminates at cycles", () => {
  const initial = new Map([["/", { parent: null, index: 0 }]]);
  const a = changeBranch(initial, "/a", { parent: "/", index: 0 });
  const b = changeBranch(a, "/b", { parent: "/", index: 0 });
  const deep = changeBranch(b, "/a/c", { parent: "/a", index: 0 });
  assert.deepEqual([...changeBranch(deep, "/a").keys()], ["/", "/b"]);
  assert.deepEqual([...changeBranch(deep, "/", { parent: null, index: 1 }).keys()], ["/"]);
  const pages = { "/": ["/a", "/b"], "/a": ["/a/c"], "/a/c": ["/"] };
  const nodes = layoutMap({ path: "/", name: "/" }, path => pages[path] && ({
    folders: pages[path].map(path => ({ path, name: path })), count: pages[path].length, index: 0,
  }));
  assert.deepEqual(nodes.map(n => n.path), ["/", "/a", "/a/c", "/b"]);
  assert.equal(nodes[0].y, 0);
  assert.ok(nodes[1].y < nodes[3].y);
});

test("Back restores the exact Map visit even after browsing its own root", () => {
  const visit = { path: "/a" };
  const remote = { id: "remote", kind: "remote", remote: { hostId: "test", path: "/a" }, mapVisit: visit, viewMode: "list" };
  const state = mapSnapshot(visit);
  state.camera = { x: 155, y: -83, scale: 1.5 };
  for (const path of ["/a", "/a/nested "]) {
    const opened = navigateRemoteTab(remote, { path });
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
