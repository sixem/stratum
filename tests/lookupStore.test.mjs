import assert from "node:assert/strict";
import test from "node:test";
import { LookupStore, staticLookupSource } from "../src/lib/lookupStore.ts";

test("notifies subscribers only when a new snapshot is published", () => {
  const first = new Map([["a", "1"]]);
  const store = new LookupStore(first);
  let calls = 0;
  const unsubscribe = store.subscribe(() => { calls += 1; });

  store.set(first);
  assert.equal(calls, 0);
  assert.equal(store.getSnapshot(), first);

  const second = new Map([["a", "2"]]);
  store.set(second);
  assert.equal(calls, 1);
  assert.equal(store.getSnapshot(), second);

  unsubscribe();
  store.set(new Map());
  assert.equal(calls, 1);
});

test("a listener can unsubscribe while the store is notifying", () => {
  const store = new LookupStore(0);
  const heard = [];
  const stopFirst = store.subscribe(() => { heard.push("first"); stopFirst(); });
  store.subscribe(() => { heard.push("second"); });
  store.set(1);
  store.set(2);
  assert.deepEqual(heard, ["first", "second", "second"]);
});

test("static sources return their value and never notify", () => {
  const lookup = new Map([["a", "1"]]);
  const source = staticLookupSource(lookup);
  assert.equal(source.getSnapshot(), lookup);
  const unsubscribe = source.subscribe(() => assert.fail("static source notified"));
  assert.equal(typeof unsubscribe, "function");
  unsubscribe();
});
