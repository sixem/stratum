// Exercise the same registration, snapshot, and dismissal sequence as Work.
import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { createServer } from "vite";

test("Work releases evicted paths while preserving registrations, local preflight, and visible outcomes", async t => {
  const server = await createServer({ configFile: false, logLevel: "silent", appType: "custom",
    resolve: { alias: { "@": resolve("src") } }, server: { middlewareMode: true, watch: { ignored: ["**"] } } });
  t.after(() => server.close());
  const { useTransferStore } = await server.ssrLoadModule("/src/modules/transferStore.ts");
  const state = useTransferStore.getState;
  const work = state();
  const completedJobs = [];
  let revision = 0;
  const snapshot = () => work.applyQueueSnapshot({ revision: ++revision, activeJobs: [], queuedJobs: [], completedJobs });
  const nativeJob = id => ({ id, kind: "copy", status: "completed", phase: "finalizing",
    counts: { copied: 100, moved: 0, skipped: 0, failed: 0 },
    capabilities: { canPause: false, canCancel: false }, work: { rootsTotal: 100, rootsCompleted: 100 } });
  for (let index = 0; index < 500; index++) {
    const id = `job-${index}`;
    const job = work.registerFileJob({ id, label: "Copy", kind: "transfer",
      items: Array.from({ length: 100 }, (_, n) => `C:\\${id}\\${n}`) });
    completedJobs.push(nativeJob(id));
    if (completedJobs.length > 20) completedJobs.shift();
    snapshot();
    job.finish();
  }
  assert.equal(state().backendJobs.length, 20);
  assert.equal(Object.values(state().jobMetadata).reduce((sum, m) => sum + m.items.length, 0), 2_000);
  assert.equal(state().backendJobs.at(-1).copied, 100);
  assert.deepEqual(state().pendingFileJobs, {});

  const before = state();
  work.applyQueueSnapshot({ revision: 1, activeJobs: [], queuedJobs: [], completedJobs: [nativeJob("job-0")] });
  work.recordJobOutcome("job-0", { failures: 1 });
  assert.equal(state(), before);

  const local = work.startJob({ label: "Connecting", items: ["local"], total: 1 });
  work.registerJob({ id: local.id, label: "Upload", items: ["local"] });
  snapshot();
  assert.equal(state().localJobs[0].id, local.id);
  work.clearFinishedJobs();
  assert.deepEqual(Object.keys(state().jobMetadata), [local.id]);
  work.recordJobOutcome("job-499", { failures: 1 });
  snapshot();
  assert.equal(state().backendJobs.length, 0);
  assert.deepEqual(Object.keys(state().jobMetadata), [local.id]);
  completedJobs.length = 0;
  completedJobs.push(nativeJob(local.id));
  snapshot();
  assert.deepEqual(state().dismissedJobIds, {});
  assert.equal(state().localJobs.length, 0);
  assert.deepEqual(state().backendJobs[0].items, ["local"]);
  work.clearFinishedJobs();
  assert.deepEqual(state().jobMetadata, {});

  // Reopening Work can load a native terminal job with no frontend registration.
  completedJobs.length = 0;
  completedJobs.push({ ...nativeJob("reopened"), status: "failed",
    counts: { copied: 0, moved: 2, skipped: 1, failed: 1 } });
  snapshot();
  const [reopened] = state().backendJobs;
  assert.deepEqual([reopened.status, reopened.copied, reopened.moved, reopened.skipped, reopened.failures],
    ["failed", 0, 2, 1, 1]);
});
