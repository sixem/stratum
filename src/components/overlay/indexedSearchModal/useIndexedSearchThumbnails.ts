// Reuse the thumbnail cache for visible indexed results without owning another view's jobs.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { requestThumbnails, toThumbnailUrl } from "@/api";
import { useThumbnailScope } from "@/hooks/domain/metadata/useThumbnailScope";
import { useThumbnailRequest } from "@/hooks/perf/timing/useThumbnailRequest";
import { getExtension, getFileKind, isSvgLikeExtension } from "@/lib/fileKind";
import type { IndexedPathMatch, ThumbnailEvent, ThumbnailHit, ThumbnailRequest,
  ThumbnailRequestOptions, ThumbnailScope } from "@/types";

const READY_LIMIT = 512;
const FLUSH_DELAY_MS = 80;
let nextVisit = 0;

type Ready = { signature: string; url: string };
type Context = {
  options: ThumbnailRequestOptions;
  key: string;
  requests: Map<string, ThumbnailRequest>;
  scope?: ThumbnailScope;
};

type Options = {
  visible: boolean;
  enabled: boolean;
  results: IndexedPathMatch[];
  query: string;
  options?: ThumbnailRequestOptions;
  optionsKey?: string;
  resetKey?: string;
};

export function useIndexedSearchThumbnails({ visible, enabled, results, query, options, optionsKey, resetKey }: Options) {
  const active = visible && enabled && Boolean(options && optionsKey);
  const visit = useMemo(() => `indexed:${++nextVisit}`, [visible, enabled, query, optionsKey, resetKey]);
  const candidates = useMemo(() => {
    if (!active || !options) return [];
    return results.filter(result => {
      if (result.kind !== "file") return false;
      if (isSvgLikeExtension(getExtension(result.name))) return options.allowSvgs;
      const kind = getFileKind(result.name);
      if (kind === "video") return options.allowVideos;
      return kind === "image";
    }).map(result => ({ path: result.path, size: null, modified: null,
      signature: `${visit}:${result.path}` } satisfies ThumbnailRequest));
  }, [active, options, results, visit]);
  const windowKey = useMemo(() => JSON.stringify([visit, candidates.map(item => item.path)]), [candidates, visit]);
  const [ready, setReady] = useState(() => new Map<string, Ready>());
  const readyRef = useRef(ready);
  const pendingUpdates = useRef(new Map<string, Ready>());
  const flushTimer = useRef<number | null>(null);
  const contextRef = useRef<Context | null>(null);
  const listenerReady = useRef<Promise<unknown> | null>(null);
  const rechecking = useRef(new Set<string>());

  const context = useMemo<Context | null>(() => active && options && optionsKey ? {
    options, key: optionsKey, requests: new Map(candidates.map(request => [request.path, request])),
  } : null, [active, windowKey, options, optionsKey]);
  useLayoutEffect(() => {
    contextRef.current = context;
    return () => { if (contextRef.current === context) contextRef.current = null; };
  }, [context]);

  const publish = useCallback((context: Context, hits: ThumbnailHit[]) => {
    if (contextRef.current !== context) return;
    for (const hit of hits) {
      const expected = context.requests.get(hit.path);
      if (!expected || hit.key !== context.key || typeof hit.signature !== "string" || hit.signature !== expected.signature) continue;
      pendingUpdates.current.set(hit.path, { signature: hit.signature, url: toThumbnailUrl(hit.thumbPath) });
    }
    if (!pendingUpdates.current.size || flushTimer.current !== null) return;
    flushTimer.current = window.setTimeout(() => {
      flushTimer.current = null;
      const next = new Map(readyRef.current);
      for (const [path, item] of pendingUpdates.current) {
        next.delete(path);
        next.set(path, item);
      }
      pendingUpdates.current.clear();
      while (next.size > READY_LIMIT) next.delete(next.keys().next().value!);
      readyRef.current = next;
      setReady(next);
    }, FLUSH_DELAY_MS);
  }, []);

  const send = useCallback(async (context: Context, scope: ThumbnailScope, requests: ThumbnailRequest[]) => {
    try {
      if (!listenerReady.current) return;
      await listenerReady.current;
      if (contextRef.current !== context || context.scope !== scope) return;
      const hits = await requestThumbnails(requests, context.options, context.key, scope);
      publish(context, hits);
    } catch {
      // Inaccessible files and unavailable thumbnail services retain their icons.
    }
  }, [publish]);

  useEffect(() => {
    if (!active) return;
    const opening = listen<ThumbnailEvent>("thumb_ready", ({ payload }) => {
      const current = contextRef.current;
      const expected = current?.requests.get(payload.path);
      if (!current || !expected || !current.scope) return;
      if (readyRef.current.get(payload.path)?.signature === expected.signature) return;
      if (payload.key === current.key && payload.signature === expected.signature) {
        publish(current, [payload]);
        return;
      }
      // A shared job may have been started by another view with its own signature.
      // Recheck the cache after it finishes rather than accepting an unverified image.
      const id = `${current.scope.generation}:${payload.path}`;
      if (rechecking.current.has(id)) return;
      rechecking.current.add(id);
      void send(current, current.scope, [expected]).finally(() => rechecking.current.delete(id));
    });
    listenerReady.current = opening;
    return () => {
      if (listenerReady.current === opening) listenerReady.current = null;
      void opening.then(stop => stop()).catch(() => {});
    };
  }, [active, publish, send]);

  const enqueue = useCallback((requests: ThumbnailRequest[], scope: ThumbnailScope) => {
    const current = contextRef.current;
    if (!current) return;
    current.scope = scope;
    void send(current, scope, requests);
  }, [send]);
  const scopedRequest = useThumbnailScope("indexed", windowKey, active, enqueue);
  const missing = useMemo(() => Array.from(context?.requests.values() ?? []).filter(request =>
    readyRef.current.get(request.path)?.signature !== request.signature), [context]);
  useThumbnailRequest(!active, active, missing, scopedRequest, windowKey);

  useEffect(() => () => {
    if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
    pendingUpdates.current.clear();
  }, []);

  const get = useCallback((path: string) => {
    const item = ready.get(path);
    return active && item?.signature === `${visit}:${path}` ? item.url : undefined;
  }, [active, ready, visit]);
  const failed = useCallback((path: string, url: string) => {
    const item = readyRef.current.get(path);
    if (!item || item.url !== url) return;
    const next = new Map(readyRef.current);
    next.delete(path);
    readyRef.current = next;
    setReady(next);
  }, []);
  return { get, failed };
}
