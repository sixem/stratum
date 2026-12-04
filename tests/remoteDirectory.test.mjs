import assert from "node:assert/strict";
import test from "node:test";
import { remoteCrumbs, remoteParent, sortRemoteEntries, filterRemoteEntries, canPreviewRemote, canPreviewRemoteVideo } from "../src/components/remote/remoteDirectory.ts";
import { compareFolderEntries } from "../src/lib/folderEntryOrder.ts";

const row = (name, size = 100, isDir = false) => ({ name, size, isDir, path: "/" + name, modified: 0 });

test("remote breadcrumbs preserve exact components, including backslashes, spaces and case", () => {
  const path = "/srv/App/a\\b/ trailing ";
  assert.deepEqual(remoteCrumbs(path).map(c => c.path), ["/", "/srv", "/srv/App", "/srv/App/a\\b", path]);
  assert.equal(remoteParent(path), "/srv/App/a\\b");
  assert.equal(remoteParent("/"), "/");
});

test("remote video thumbnails require a regular file and stable metadata", () => {
  assert.equal(canPreviewRemoteVideo(row("video.MP4", 1024 ** 3)), true);
  for (const entry of [row("video.mp4", 0), row("video.mp4", null), row("video.mp4", 100, true),
    { ...row("video.mp4"), modified: null }, { ...row("video.mp4"), isSymlink: true }, row("image.png")]) {
    assert.equal(canPreviewRemoteVideo(entry), false);
  }
});

test("hidden filtering and sorting display case-distinct names without changing the remote listing", () => {
  const entries = [row("file2", 20), row(".profile", 1), row("FILE", 10), row("App", null, true), row("app", null, true)];
  const sorted = sortRemoteEntries(entries, { key: "size", dir: "desc" }, false);
  assert.deepEqual(new Set(sorted.slice(0, 2).map(e => e.name)), new Set(["app", "App"]));
  assert.deepEqual(sorted.slice(2).map(e => e.name), ["file2", "FILE"]);
  assert.deepEqual(filterRemoteEntries(sortRemoteEntries(entries, { key: "name", dir: "asc" }, true), "ApP").map(e => e.name).sort(), ["App", "app"]);
  assert.equal(entries[0].name, "file2");
});

test("filtering an ordered remote listing preserves the original result for every sort", () => {
  const entries = [row("file2", 20), row(".profile", 1), row("FILE", 10), row("App", null, true),
    row("app", null, true), { ...row("File", 10), isSymlink: true, isDir: true }, row("a file", null)];
  const original = entries.slice();
  for (const key of ["name", "size", "modified"]) for (const dir of ["asc", "desc"]) {
    for (const showHidden of [true, false]) {
      const sort = { key, dir };
      const ordered = sortRemoteEntries(entries, sort, showHidden);
      assert.equal(filterRemoteEntries(ordered, ""), ordered);
      for (const query of ["", "file", ".", "AP", "missing"]) {
        const previous = entries.filter(entry => (showHidden || !entry.name.startsWith(".")) &&
          entry.name.toLowerCase().includes(query.toLowerCase()))
          .sort((a, b) => compareFolderEntries(a, b, sort, true));
        assert.deepEqual(filterRemoteEntries(ordered, query), previous);
      }
    }
  }
  assert.deepEqual(entries, original);
});

test("supported images can use cached thumbnails even when large", () => {
  assert.equal(canPreviewRemote(row("image.JPEG", 1024 ** 2)), true);
  assert.equal(canPreviewRemote(row("image.png", 1024 ** 2 + 1)), true);
  for (const entry of [row("image.svg"), row("image.png", null), row("image.png", 25, true), { ...row("image.png"), isSymlink: true }]) {
    assert.equal(canPreviewRemote(entry), false);
  }
});
