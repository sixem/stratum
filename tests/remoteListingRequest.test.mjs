import assert from "node:assert/strict";
import test from "node:test";
import { remoteListingRequest } from "../src/modules/remoteListingRequest.ts";

test("an abort while registration is pending cancels it without starting a listing", async () => {
  const controller = new AbortController();
  const cancelled = [];
  let finishRegistration;
  let listed = false;
  const request = remoteListingRequest(controller.signal,
    () => new Promise(resolve => { finishRegistration = resolve; }),
    async () => { listed = true; },
    async id => { cancelled.push(id); });
  controller.abort();
  finishRegistration("first");
  await assert.rejects(request, { name: "AbortError" });
  assert.equal(listed, false);
  assert.deepEqual(cancelled, ["first"]);
});

test("aborting an active listing cancels only its own request", async () => {
  const first = new AbortController();
  const second = new AbortController();
  const cancelled = [];
  let finishFirst;
  let finishSecond;
  const cancel = async id => { cancelled.push(id); };
  const pendingFirst = remoteListingRequest(first.signal, async () => "first",
    () => new Promise(resolve => { finishFirst = resolve; }), cancel);
  const pendingSecond = remoteListingRequest(second.signal, async () => "second",
    () => new Promise(resolve => { finishSecond = resolve; }), cancel);
  await Promise.resolve();
  first.abort();
  assert.deepEqual(cancelled, ["first"]);
  finishFirst("outdated");
  finishSecond("current");
  assert.equal(await pendingFirst, "outdated");
  assert.equal(await pendingSecond, "current");
});

test("a failed listing cleans up its registration", async () => {
  const cancelled = [];
  await assert.rejects(remoteListingRequest(new AbortController().signal, async () => "first",
    async () => { throw new Error("invoke failed"); }, async id => { cancelled.push(id); }), /invoke failed/);
  assert.deepEqual(cancelled, ["first"]);
});
