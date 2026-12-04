// Shared watcher event normalization + subscription helpers for useDirWatch.
// Keeping the native event shapes out of the hook makes the queueing flow
// easier to read and keeps both watcher events consistent.
import { listen } from "@tauri-apps/api/event";
import type { DirChangedEvent, DirRenameEvent } from "@/types";

export type QueuedWatchChange = {
  watchedPath: string;
  // Entries that were created, removed, renamed or otherwise changed.
  entryPaths: string[];
  // Entries that were only written to, so only their size or date changed.
  writtenPaths: string[];
  rename?: boolean;
  // Too many entries changed to list; the folder should be listed again.
  overflow?: boolean;
  rescan?: boolean;
  watchFailed?: boolean;
};

type Normalizer<Payload> = (payload: Payload | null | undefined) => QueuedWatchChange | null;

type SubscribeToWatchEventOptions<Payload> = {
  eventName: string;
  normalizePayload: Normalizer<Payload>;
  onChange: (change: QueuedWatchChange) => void;
  onReady?: () => void;
  onError: (error: unknown) => void;
};

const toTrimmedPath = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const collectEntryPaths = (paths: Array<string | null | undefined>) => {
  const nextPaths: string[] = [];
  paths.forEach((path) => {
    const trimmedPath = toTrimmedPath(path);
    if (trimmedPath) {
      nextPaths.push(trimmedPath);
    }
  });
  return nextPaths;
};

export const normalizeDirChangedEvent = (
  payload: DirChangedEvent | null | undefined,
): QueuedWatchChange | null => {
  const watchedPath = toTrimmedPath(payload?.path);
  if (!watchedPath) {
    return null;
  }

  return {
    watchedPath,
    entryPaths: collectEntryPaths(payload?.paths ?? []),
    writtenPaths: collectEntryPaths(payload?.writtenPaths ?? []),
    overflow: payload?.overflow === true,
    rescan: payload?.rescan === true,
    watchFailed: payload?.watchFailed === true,
  };
};

export const normalizeDirRenameEvent = (
  payload: DirRenameEvent | null | undefined,
): QueuedWatchChange | null => {
  const watchedPath = toTrimmedPath(payload?.path);
  if (!watchedPath) {
    return null;
  }

  const entryPaths =
    payload?.paths && payload.paths.length > 0
      ? collectEntryPaths(payload.paths)
      : collectEntryPaths([payload?.from, payload?.to]);

  return {
    watchedPath,
    entryPaths,
    writtenPaths: [],
    rename: true,
  };
};

export const subscribeToWatchEvent = <Payload>({
  eventName,
  normalizePayload,
  onChange,
  onReady,
  onError,
}: SubscribeToWatchEventOptions<Payload>) => {
  let active = true;
  let unlisten: (() => void) | null = null;

  void listen<Payload>(eventName, (event) => {
    const change = normalizePayload(event.payload);
    if (!change) {
      return;
    }
    onChange(change);
  })
    .then((stop) => {
      if (!active) {
        stop();
        return;
      }
      unlisten = stop;
      onReady?.();
    })
    .catch((error) => {
      if (active) onError(error);
    });

  return () => {
    active = false;
    unlisten?.();
  };
};
