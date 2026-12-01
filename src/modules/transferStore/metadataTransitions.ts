// Transfer metadata transitions.
// These helpers keep per-job labels and outcome summaries in sync with visible jobs.
import type { TransferJobMetadata, TransferStoreState } from "../transferStore.types";
import {
  normalizeItems,
  patchJob,
  updateJobCollections,
} from "./shared";

export const registerJobMetadataTransition = (
  state: TransferStoreState,
  id: string,
  input: { label: string; items?: string[] },
): TransferStoreState => {
  return {
    ...state,
    jobMetadata: {
      ...state.jobMetadata,
      [id]: {
        ...state.jobMetadata[id],
        label: input.label,
        items: normalizeItems(input.items),
      },
    },
  };
};

const updateMetadata = (
  state: TransferStoreState,
  id: string,
  patch: Partial<TransferJobMetadata>,
): TransferStoreState => {
  const metadata = state.jobMetadata[id];
  const label = metadata?.label
    ?? state.backendJobs.find(job => job.id === id)?.label
    ?? state.localJobs.find(job => job.id === id)?.label;
  // A late command result must not recreate metadata after eviction or dismissal.
  if (label === undefined) return state;
  return {
    ...state,
    jobMetadata: {
      ...state.jobMetadata,
      [id]: { ...metadata, label, ...patch },
    },
    ...updateJobCollections(state, id, (job) => patchJob(job, patch)),
  };
};

export const updateJobLabelTransition = (state: TransferStoreState, id: string, label: string) =>
  updateMetadata(state, id, { label });

export const recordJobOutcomeTransition = (
  state: TransferStoreState,
  id: string,
  patch: Partial<Pick<TransferJobMetadata, "copied" | "moved" | "skipped" | "failures">>,
): TransferStoreState => updateMetadata(state, id, patch);
