// Request previews only for visible, supported remote images.
import { useCallback, useEffect, useRef, useState } from "react";
import { canPreviewRemote, canPreviewRemoteVideo, type RemoteEntry } from "./remoteDirectory";
import { getRemoteThumbnail, requestRemoteThumbnail, remoteThumbnailGeneration, REMOTE_THUMBNAILS_CLEARED, REMOTE_THUMBNAIL_UPDATED } from "./remoteThumbnailCache";
import { VisibleThumbnailQueue } from "./visibleThumbnailQueue";

type ThumbnailItem = { key: string; entry: RemoteEntry };

export function useRemoteThumbnails(profileId: string, sessionId: number, visible: RemoteEntry[], enabled: boolean, videosEnabled = false) {
  const local = useRef(new Map<string, string | null>());
  const worker = useRef<VisibleThumbnailQueue<ThumbnailItem> | null>(null);
  const [, repaint] = useState(0);
  const [cacheRevision, setCacheRevision] = useState(0);
  useEffect(() => {
    const clear = () => { local.current.clear(); setCacheRevision(value => value + 1); };
    window.addEventListener(REMOTE_THUMBNAILS_CLEARED, clear);
    window.addEventListener(REMOTE_THUMBNAIL_UPDATED, clear);
    return () => { window.removeEventListener(REMOTE_THUMBNAILS_CLEARED, clear); window.removeEventListener(REMOTE_THUMBNAIL_UPDATED, clear); };
  }, []);
  const keyFor = useCallback((entry: RemoteEntry) =>
    JSON.stringify([profileId, sessionId, entry.path, entry.size, entry.modified]), [profileId, sessionId]);
  useEffect(() => {
    const generation = remoteThumbnailGeneration();
    const queue = new VisibleThumbnailQueue<ThumbnailItem>(async ({ key, entry }, signal) => {
      signal.throwIfAborted();
      if (local.current.has(key) || getRemoteThumbnail(profileId, sessionId, entry)) return;
      const image = await requestRemoteThumbnail(profileId, sessionId, entry, signal);
      if (signal.aborted || generation !== remoteThumbnailGeneration()) return;
      local.current.set(key, image);
      if (local.current.size > 128) local.current.delete(local.current.keys().next().value!);
      if (image) repaint(n => n + 1);
    });
    worker.current = queue;
    return () => { queue.dispose(); if (worker.current === queue) worker.current = null; };
  }, [profileId, sessionId, cacheRevision]);
  useEffect(() => {
    if (!enabled && !videosEnabled) local.current.clear();
    worker.current?.update(visible.filter(entry =>
      (enabled && canPreviewRemote(entry)) || (videosEnabled && canPreviewRemoteVideo(entry))
    ).map(entry => ({ key: keyFor(entry), entry })));
  }, [enabled, videosEnabled, keyFor, visible, cacheRevision]);
  return (entry: RemoteEntry) => ((enabled && canPreviewRemote(entry)) || (videosEnabled && canPreviewRemoteVideo(entry))) &&
    (getRemoteThumbnail(profileId, sessionId, entry) ?? local.current.get(keyFor(entry)));
}
