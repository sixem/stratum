// Manages thumbnail requests and caches by view settings.
// Ready thumbnails are published to a stable LookupStore instead of React state,
// so only the views that display thumbnails re-render as images arrive.
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { requestThumbnails, toThumbnailUrl } from "@/api";
import { getExtension, getPathName, isSvgLikeExtension, makeDebug } from "@/lib";
import { canThumbnailFile } from "@/lib/fileKind";
import { LookupStore } from "@/lib/lookupStore";
import { ThumbnailCache } from "./thumbnailCache";
import type {
  SetVisibleThumbnails, ThumbnailEvent, ThumbnailLookup, ThumbnailRequest, ThumbnailRequestOptions,
  ThumbnailScope, ThumbnailSource,
} from "@/types";

const buildOptionsKey = (options: ThumbnailRequestOptions, dark = options.darkSvgPreviews) => {
  const quality = options.format === "jpeg" ? options.quality : "lossless";
  const videoFlag = options.allowVideos ? "video" : "no-video";
  const svgFlag = !options.allowSvgs ? "no-svg" : dark ? "svg-dark" : "svg";
  return [options.size, options.format, quality, videoFlag, svgFlag].join(":");
};

// Include metadata so edits invalidate cache even when the path stays the same.
const buildSignature = (request: ThumbnailRequest, optionsKey: string) => {
  const size = request.size ?? "none";
  const modified = request.modified ?? "none";
  return `${optionsKey}:${request.path}:${size}:${modified}`;
};

// Batch thumbnail ready events to avoid re-rendering for every single image.
const THUMB_EVENT_FLUSH_MS = 80;
const THUMB_BATCH_SIZE = 120;
const perf = makeDebug("perf:thumbs");

// Deduplicate thumbnail requests by path while preserving any known metadata.
const normalizeRequests = (requests: ThumbnailRequest[], options: ThumbnailRequestOptions) => {
  const merged = new Map<string, ThumbnailRequest>();
  requests.forEach((request) => {
    const trimmed = request.path.trim();
    if (!canThumbnailFile(getPathName(trimmed), options.allowVideos, options.allowSvgs)) return;
    const next: ThumbnailRequest = {
      path: trimmed,
      size: request.size ?? null,
      modified: request.modified ?? null,
      signature: request.signature,
      failedUrl: request.failedUrl,
    };
    const existing = merged.get(trimmed);
    if (!existing) {
      merged.set(trimmed, next);
      return;
    }
    merged.set(trimmed, {
      path: trimmed,
      size: next.size ?? existing.size ?? null,
      modified: next.modified ?? existing.modified ?? null,
      signature: next.signature ?? existing.signature,
      failedUrl: next.failedUrl ?? existing.failedUrl,
    });
  });
  return merged;
};

export const useThumbnails = (
  options: ThumbnailRequestOptions,
  enabled: boolean,
  resetKey?: string,
) => {
  const [cache] = useState(() => new ThumbnailCache());
  const [thumbnails] = useState(() => new LookupStore<ThumbnailLookup>(cache.publish()));
  // Both panes may need the same queued render. Deduplicate only within a visit
  // so each view can register its interest with the backend.
  const pending = useRef(new WeakMap<ThumbnailScope, Map<string, ThumbnailRequest>>());
  const flushTimerRef = useRef<number | null>(null);
  const optionsKey = useMemo(() => buildOptionsKey(options), [options]);
  const otherSvgThemeKey = useMemo(
    () => options.allowSvgs ? buildOptionsKey(options, !options.darkSvgPreviews) : null,
    [options],
  );
  const optionsKeyRef = useRef(optionsKey);
  const otherSvgThemeKeyRef = useRef(otherSvgThemeKey);
  const resetKeyRef = useRef(resetKey);

  // Subscribers apply each new snapshot as a transition (see useLookupSnapshot).
  const publish = useCallback(() => {
    thumbnails.set(cache.publish());
  }, [cache, thumbnails]);

  const setVisibleThumbnails = useCallback<SetVisibleThumbnails>((view, paths) => {
    if (cache.setVisible(view, paths)) publish();
  }, [cache, publish]);

  const clearFlushTimer = useCallback(() => {
    if (flushTimerRef.current != null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current != null) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      publish();
    }, THUMB_EVENT_FLUSH_MS);
  }, [publish]);

  useEffect(() => {
    if (optionsKeyRef.current === optionsKey) return;
    optionsKeyRef.current = optionsKey;
    otherSvgThemeKeyRef.current = otherSvgThemeKey;
    pending.current = new WeakMap();
    clearFlushTimer();
    thumbnails.set(cache.clear());
  }, [cache, clearFlushTimer, optionsKey, otherSvgThemeKey, thumbnails]);

  useEffect(() => {
    if (resetKey === undefined) return;
    if (resetKeyRef.current === resetKey) return;
    resetKeyRef.current = resetKey;
    pending.current = new WeakMap();
    clearFlushTimer();
    thumbnails.set(cache.clear());
  }, [cache, clearFlushTimer, resetKey, thumbnails]);

  useEffect(() => {
    return () => {
      pending.current = new WeakMap();
      clearFlushTimer();
    };
  }, [clearFlushTimer]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;
    const setup = async () => {
      const stop = await listen<ThumbnailEvent>("thumb_ready", (event) => {
        if (!active) return;
        const payload = event.payload;
        if (!payload || payload.scope.view === "indexed") return;
        // A raster job in flight also serves the other SVG theme.
        if (payload.key !== optionsKeyRef.current && (
          payload.key !== otherSvgThemeKeyRef.current ||
          isSvgLikeExtension(getExtension(getPathName(payload.path)))
        )) return;
        cache.store(payload.path, toThumbnailUrl(payload.thumbPath), payload.signature);
        scheduleFlush();
      });
      if (!active) {
        stop();
        return;
      }
      unlisten = stop;
    };
    void setup();
    return () => {
      active = false;
      if (unlisten) {
        unlisten();
      }
    };
  }, [cache, scheduleFlush]);

  const request = useCallback(
    async (requests: ThumbnailRequest[], scope: ThumbnailScope, signal: AbortSignal) => {
      if (!enabled || signal.aborted) return;
      const pendingBatches = pending.current;
      const draining = pendingBatches.get(scope);
      const queue = draining ?? new Map<string, ThumbnailRequest>();
      const key = optionsKeyRef.current;
      for (const item of normalizeRequests(requests, options).values()) {
        const saved = cache.get(item.path);
        const signature = item.signature ?? (item.failedUrl ? saved?.signature : undefined) ?? buildSignature(item, key);
        if (item.failedUrl) {
          if (!cache.canRetry(item.path, item.failedUrl)) continue;
        } else if (saved?.signature === signature) continue;
        const queued = queue.get(item.path);
        if (queued?.signature === signature && (!item.failedUrl || item.failedUrl === queued.failedUrl)) continue;
        queue.set(item.path, { ...item, signature });
      }
      if (draining || !queue.size) return;
      pendingBatches.set(scope, queue);

      // A visit has one IPC request in flight. Concurrent callers can add or update
      // entries, including while the first batch has returned no immediate cache hits.
      const current = () => !signal.aborted && pending.current === pendingBatches;
      while (queue.size && current()) {
        const batch = new Map<string, ThumbnailRequest>();
        for (const [path, item] of queue) {
          batch.set(path, item);
          if (batch.size === THUMB_BATCH_SIZE) break;
        }
        const payload = Array.from(batch.values(), ({ failedUrl, ...item }) => {
          if (failedUrl) cache.markRetry(item.path, failedUrl);
          return item;
        });
        try {
          const start = perf.enabled ? performance.now() : 0;
          const hits = await requestThumbnails(payload, options, key, scope);
          if (!current()) break;
          if (perf.enabled) perf("thumb request: batch=%d hits=%d in %dms", batch.size, hits.length, Math.round(performance.now() - start));
          for (const hit of hits) {
            const item = batch.get(hit.path);
            if (!item || item !== queue.get(hit.path)) continue;
            cache.store(hit.path, toThumbnailUrl(hit.thumbPath), hit.signature ?? item.signature);
          }
          if (hits.length) publish();
        } catch {
          // Other batches remain eligible if one IPC request fails.
        }
        for (const [path, item] of batch) {
          if (queue.get(path) === item) queue.delete(path);
        }
      }
      pendingBatches.delete(scope);
    },
    [cache, enabled, options, publish],
  );

  const thumbnailSource: ThumbnailSource = thumbnails;
  return { thumbnails: thumbnailSource, requestThumbnails: request, setVisibleThumbnails, optionsKey };
};
