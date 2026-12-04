// Queue-snapshot transitions.
// Snapshot reconciliation stays separate from progress hints so the backend contract is easier to follow.
import type {
  TransferJobPhase,
  TransferJobSnapshot,
  TransferJobsSnapshotEvent,
  TransferQueueSnapshot,
} from "@/types";
import type {
  TransferJob,
  TransferJobMetadata,
  TransferStatus,
  TransferStoreState,
} from "../transferStore.types";
import {
  buildThroughputSamples,
  getDefaultJobLabel,
  isActiveStatus,
  isTerminalStatus,
} from "./shared";

const TRANSFER_PHASE_ORDER: Record<TransferJobPhase, number> = {
  planning: 0,
  ready: 1,
  executing: 2,
  finalizing: 3,
};

const resolveSnapshotStatus = (
  snapshotStatus: TransferStatus,
  snapshotPhase: TransferJobPhase,
  previousStatus?: TransferStatus,
  previousPhase?: TransferJobPhase,
): TransferStatus => {
  if (!previousStatus) {
    return snapshotStatus;
  }
  if (isTerminalStatus(previousStatus)) {
    return previousStatus;
  }
  const queuedReadyTransition =
    snapshotStatus === "queued" &&
    snapshotPhase === "ready" &&
    previousStatus === "running" &&
    previousPhase === "planning";
  if (queuedReadyTransition) {
    return snapshotStatus;
  }
  if (snapshotStatus === "queued" && previousStatus !== "queued") {
    return previousStatus;
  }
  return snapshotStatus;
};

const resolveSnapshotPhase = (
  snapshotPhase: TransferJobPhase,
  resolvedStatus: TransferStatus,
  previousStatus?: TransferStatus,
  previousPhase?: TransferJobPhase,
): TransferJobPhase => {
  if (isTerminalStatus(resolvedStatus)) {
    return "finalizing";
  }
  if (!previousPhase || !previousStatus) {
    return snapshotPhase;
  }
  if (snapshotPhase === "planning" && previousStatus !== "queued") {
    return previousPhase;
  }
  if (TRANSFER_PHASE_ORDER[snapshotPhase] < TRANSFER_PHASE_ORDER[previousPhase]) {
    return previousPhase;
  }
  return snapshotPhase;
};

const buildTransferJobFromSnapshot = (
  snapshotJob: TransferJobSnapshot,
  previousJob: TransferJob | undefined,
  metadata: TransferJobMetadata | undefined,
  now: number,
): TransferJob => {
  const total = snapshotJob.work.filesTotal ?? snapshotJob.work.rootsTotal;
  const processed =
    snapshotJob.work.filesTotal != null
      ? snapshotJob.work.filesCompleted
      : snapshotJob.work.rootsCompleted;
  const bytesCompleted = snapshotJob.work.bytesCompleted ?? 0;
  const currentPathChanged =
    snapshotJob.currentPath !== undefined &&
    snapshotJob.currentPath !== previousJob?.currentPath;
  const nextStatus = resolveSnapshotStatus(
    snapshotJob.status,
    snapshotJob.phase,
    previousJob?.status,
    previousJob?.phase,
  );
  const nextPhase = resolveSnapshotPhase(
    snapshotJob.phase,
    nextStatus,
    previousJob?.status,
    previousJob?.phase,
  );
  const startedNow =
    previousJob == null ||
    (previousJob.status === "queued" && nextStatus !== "queued");
  const startedAt = startedNow ? now : previousJob?.startedAt ?? now;
  const activityAt = isTerminalStatus(nextStatus)
    ? isTerminalStatus(previousJob?.status ?? "queued")
      ? previousJob?.activityAt ?? now
      : now
    : now;
  const finishedAt = isTerminalStatus(nextStatus)
    ? previousJob?.finishedAt ?? now
    : undefined;
  const keepByteHints = nextStatus === "running" || nextStatus === "paused";
  const keepTransientHints = keepByteHints && nextPhase === previousJob?.phase;
  const bridgePlanningStatusHint =
    keepByteHints &&
    (previousJob?.phase === "planning" || previousJob?.phase === "ready") &&
    nextPhase === "executing";
  const currentBytes =
    keepByteHints && !currentPathChanged ? previousJob?.currentBytes : undefined;
  const currentTotalBytes =
    keepByteHints && !currentPathChanged
      ? previousJob?.currentTotalBytes
      : undefined;
  const currentStartedAt =
    keepByteHints && !currentPathChanged
      ? previousJob?.currentStartedAt
      : undefined;
  const throughputSamples = buildThroughputSamples(
    previousJob?.throughputSamples,
    nextStatus,
    processed,
    bytesCompleted,
    now,
  );

  return {
    id: snapshotJob.id,
    label:
      metadata?.label ??
      previousJob?.label ??
      getDefaultJobLabel(snapshotJob.kind),
    kind: snapshotJob.kind,
    backendManaged: true,
    capabilities: snapshotJob.capabilities,
    status: nextStatus,
    phase: nextPhase,
    total,
    processed,
    addedAt: previousJob?.addedAt ?? now,
    startedAt,
    activityAt,
    finishedAt,
    destination: snapshotJob.destination,
    items: metadata?.items ?? previousJob?.items,
    currentPath:
      snapshotJob.currentPath !== undefined
        ? snapshotJob.currentPath ?? undefined
        : previousJob?.currentPath,
    currentBytes,
    currentTotalBytes,
    progressPercent: keepTransientHints ? previousJob?.progressPercent : undefined,
    statusText:
      keepTransientHints || bridgePlanningStatusHint
        ? previousJob?.statusText
        : undefined,
    rateText: keepTransientHints ? previousJob?.rateText : undefined,
    currentStartedAt,
    bytesCompleted,
    bytesTotal: snapshotJob.work.bytesTotal ?? undefined,
    throughputSamples,
    copied: snapshotJob.counts?.copied ?? metadata?.copied ?? previousJob?.copied,
    moved: snapshotJob.counts?.moved ?? metadata?.moved ?? previousJob?.moved,
    skipped: snapshotJob.counts?.skipped ?? metadata?.skipped ?? previousJob?.skipped,
    failures: snapshotJob.counts?.failed ?? metadata?.failures ?? previousJob?.failures,
  };
};

export const applyQueueSnapshotTransition = (
  state: TransferStoreState,
  snapshot: TransferQueueSnapshot | TransferJobsSnapshotEvent,
  now: number,
): TransferStoreState => {
  // Multiple workers may emit snapshots out of order after releasing the manager lock.
  if (snapshot.revision <= state.snapshotRevision) return state;

  const previousJobsById = new Map(
    state.backendJobs.map((job) => [job.id, job]),
  );
  const nativeJobs = [...snapshot.activeJobs, ...snapshot.queuedJobs, ...snapshot.completedJobs];
  const nativeIds = new Set(nativeJobs.map(job => job.id));
  const backendJobs = nativeJobs
    .filter((job) => {
      const dismissed = state.dismissedJobIds[job.id];
      if (!dismissed) {
        return true;
      }
      return isActiveStatus(job.status);
    })
    .map((job) =>
      buildTransferJobFromSnapshot(
        job,
        previousJobsById.get(job.id),
        state.jobMetadata[job.id],
        now,
      ),
    );

  // A registration may precede its first snapshot. Only retire metadata for
  // jobs that the native queue previously reported and has since evicted.
  let jobMetadata = state.jobMetadata;
  for (const id of previousJobsById.keys()) {
    if (nativeIds.has(id) || !jobMetadata[id]) continue;
    if (jobMetadata === state.jobMetadata) jobMetadata = { ...jobMetadata };
    delete jobMetadata[id];
  }
  let dismissedJobIds = state.dismissedJobIds;
  for (const id of Object.keys(dismissedJobIds)) {
    if (nativeIds.has(id)) continue;
    if (dismissedJobIds === state.dismissedJobIds) dismissedJobIds = { ...dismissedJobIds };
    delete dismissedJobIds[id];
  }
  return {
    ...state,
    snapshotRevision: snapshot.revision,
    backendJobs,
    jobMetadata,
    dismissedJobIds,
    // The queue now owns these IDs, including their cancel/pause controls.
    localJobs: state.localJobs.filter(job => !nativeIds.has(job.id)),
  };
};
