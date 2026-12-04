import assert from "node:assert/strict";
import test from "node:test";
import { planGalleryReveal } from "../src/lib/galleryReveal.ts";

const folder = (id, path, search = "") => ({ id, kind: "folder", path, search });
const remote = (id, hostId, path, search = "") => ({ id, kind: "remote", path: "", search, remote: { hostId, path } });
const sessions = (main, bottom, activeMain = null, activeBottom = null) => ({
  main: { tabs: main, activeTabId: activeMain }, bottom: { tabs: bottom, activeTabId: activeBottom },
});

test("gallery reveal reuses the originating tab, then a matching tab in either pane", () => {
  const main = folder("main", "C:\\Photos");
  const bottom = folder("bottom", "C:\\Photos");
  const origin = { pane: "bottom", tabId: "bottom", tabPath: "C:\\Photos", folderPath: "C:\\Photos", search: "" };
  assert.equal(planGalleryReveal("C:\\Photos\\a.png", undefined, origin, sessions([main], [bottom]))?.tabId, "bottom");
  assert.equal(planGalleryReveal("C:\\Photos\\a.png", undefined, origin, sessions([main], [bottom]))?.keepSearch, true);
  assert.equal(planGalleryReveal("C:\\Photos\\a.png", undefined, origin, sessions([main], [folder("bottom", "C:\\Photos", "changed")]))?.keepSearch, false);
  const match = planGalleryReveal("C:\\Photos\\a.png", undefined, undefined, sessions([], [bottom]));
  assert.equal(match?.pane, "bottom");
  assert.equal(match?.tabId, "bottom");
});

test("gallery reveal does not reuse a changed tab or a case-distinct folder", () => {
  const changed = folder("old", "C:\\Elsewhere");
  const lower = folder("lower", "C:\\photos");
  const origin = { pane: "main", tabId: "old", tabPath: "C:\\Photos", folderPath: "C:\\Photos", search: "" };
  const reveal = planGalleryReveal("C:\\Photos\\a.png", undefined, origin, sessions([changed, lower], []));
  assert.equal(reveal?.tabId, undefined);
  assert.equal(reveal?.folder, "C:\\Photos");
});

test("remote reveals preserve host and path identity and reuse source aliases", () => {
  const alias = remote("source", "host-a", "/alias");
  const origin = { pane: "bottom", tabId: "source", tabPath: "/alias", folderPath: "/data/Foo", search: "" };
  const state = sessions([remote("wrong-host", "host-b", "/data/Foo"), remote("case", "host-a", "/data/foo")], [alias]);
  assert.equal(planGalleryReveal("/data/Foo/a.png", "host-a", origin, state)?.tabId, "source");
  const other = planGalleryReveal("/data/Foo/a.png", "host-a", undefined, state);
  assert.equal(other?.tabId, undefined);
  assert.equal(other?.folder, "/data/Foo");
});
