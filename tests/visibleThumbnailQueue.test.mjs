import assert from "node:assert/strict";
import test from "node:test";
import { VisibleThumbnailQueue } from "../src/components/remote/visibleThumbnailQueue.ts";

const tick = () => new Promise(resolve => setImmediate(resolve));
const item = key => ({ key });

test("visible work survives viewport changes and obsolete work does not block the new view", async () => {
  const started = [];
  const requests = new Map();
  const queue = new VisibleThumbnailQueue((entry, signal) => new Promise(resolve => {
    started.push(entry.key);
    requests.set(entry.key, { signal, resolve });
  }));
  queue.update([item("a"), item("b")]);
  await tick();
  queue.update([item("a"), item("c")]);
  assert.equal(requests.get("a").signal.aborted, false);
  assert.deepEqual(started, ["a"]);

  queue.update([item("c"), item("d")]);
  await tick();
  assert.equal(requests.get("a").signal.aborted, true);
  assert.deepEqual(started, ["a", "c"]);
  requests.get("a").resolve();
  await tick();
  assert.deepEqual(started, ["a", "c"]);
  requests.get("c").resolve();
  await tick();
  assert.deepEqual(started, ["a", "c", "d"]);
  queue.dispose();
  assert.equal(requests.get("d").signal.aborted, true);
});

test("an abandoned item can be reacquired before its old request finishes", async () => {
  const started = [];
  const queue = new VisibleThumbnailQueue((entry, signal) => new Promise(resolve => {
    started.push({ key: entry.key, signal, resolve });
  }));
  queue.update([item("a")]);
  await tick();
  queue.update([item("b")]);
  await tick();
  queue.update([item("a")]);
  await tick();
  assert.deepEqual(started.map(request => request.key), ["a", "b", "a"]);
  assert.equal(started[0].signal.aborted, true);
  assert.equal(started[1].signal.aborted, true);
  assert.equal(started[2].signal.aborted, false);
  started[0].resolve();
  await tick();
  assert.equal(started.length, 3);
  queue.dispose();
});
