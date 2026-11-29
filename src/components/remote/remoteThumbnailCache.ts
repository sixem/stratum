// Share small previews across tabs for the lifetime of an SSH session.
import { invoke } from "@tauri-apps/api/core";
import { remoteSessionRequest } from "@/modules/remoteSessionRequest";
import { useSettingsStore } from "@/modules/settings.store";
import { canPreviewRemoteVideo, type RemoteEntry } from "./remoteDirectory";
import { requestRemoteVideoThumbnail } from "./remoteVideoThumbnail";

const MAX_ENTRIES = 256;
const MAX_BYTES = 16 * 1024 * 1024;
const cache = new Map<string, string>();
type PendingThumbnail = {
  controller: AbortController;
  promise: Promise<string | null>;
  consumers: number;
  settled: boolean;
};
const pending = new Map<string, PendingThumbnail>();
let cacheBytes = 0;
let generation = 0;
export const remoteThumbnailGeneration = () => generation;
export const REMOTE_THUMBNAILS_CLEARED = "stratum-remote-thumbnails-cleared";
export const REMOTE_THUMBNAIL_UPDATED = "stratum-remote-thumbnail-updated";

export function clearRemoteThumbnailMemory() {
  generation++;
  cache.clear();
  cacheBytes = 0;
  const requests = [...pending.values()];
  pending.clear();
  requests.forEach(request => request.controller.abort());
  window.dispatchEvent(new Event(REMOTE_THUMBNAILS_CLEARED));
}

const keyFor = (profileId: string, sessionId: number, entry: RemoteEntry) =>
  JSON.stringify([profileId, sessionId, entry.path, entry.size, entry.modified]);

export function getRemoteThumbnail(profileId: string, sessionId: number, entry: RemoteEntry) {
  if (entry.size === null || entry.modified === null) return undefined;
  const key = keyFor(profileId, sessionId, entry);
  const image = cache.get(key);
  if (image) {
    cache.delete(key);
    cache.set(key, image);
  }
  return image;
}

// A request may be shared by the grid, gallery and another pane. Only stop it
// when none of those consumers still needs the result.
function subscribe(key: string, request: PendingThumbnail, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  request.consumers++;
  return new Promise<string | null>((resolve, reject) => {
    let finished = false;
    const finish = () => {
      if (finished) return false;
      finished = true;
      signal?.removeEventListener("abort", abort);
      request.consumers--;
      if (!request.settled && request.consumers === 0) {
        if (pending.get(key) === request) pending.delete(key);
        request.controller.abort();
      }
      return true;
    };
    const abort = () => { if (finish()) reject(signal?.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    request.promise.then(image => { if (finish()) resolve(image); }, error => { if (finish()) reject(error); });
  });
}

export function requestRemoteThumbnail(profileId: string, sessionId: number, entry: RemoteEntry, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const cached = getRemoteThumbnail(profileId, sessionId, entry);
  if (cached) return Promise.resolve(cached);
  const key = keyFor(profileId, sessionId, entry);
  const existing = pending.get(key);
  if (existing) return subscribe(key, existing, signal);
  const requestGeneration = generation;
  const controller = new AbortController();
  const remote = { profileId, sessionId };
  const work = canPreviewRemoteVideo(entry)
    ? requestRemoteVideoThumbnail(profileId, sessionId, entry, controller.signal)
    : remoteSessionRequest(controller.signal,
      () => invoke<string>("remote_begin_thumbnail", remote),
      requestId => invoke<string | null>("remote_thumbnail", { ...remote, requestId, path: entry.path,
        cacheMb: useSettingsStore.getState().thumbnailCacheMb }),
      requestId => invoke("remote_cancel_thumbnail", { ...remote, requestId }));
  const request: PendingThumbnail = { controller, consumers: 0, settled: false, promise: Promise.resolve(null) };
  request.promise = work
    .then(image => {
      if (controller.signal.aborted || generation !== requestGeneration || !image || !/^data:image\/webp;base64,/.test(image)) return null;
      // Missing metadata cannot reliably identify an unchanged remote file.
      if (generation === requestGeneration && entry.size !== null && entry.modified !== null && image.length <= MAX_BYTES) {
        const previous = cache.get(key);
        if (previous) cacheBytes -= previous.length;
        cache.set(key, image);
        cacheBytes += image.length;
        while (cache.size > MAX_ENTRIES || cacheBytes > MAX_BYTES) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cacheBytes -= cache.get(oldest)!.length;
          cache.delete(oldest);
        }
      }
      return image;
    }).finally(() => {
      request.settled = true;
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return subscribe(key, request, signal);
}
