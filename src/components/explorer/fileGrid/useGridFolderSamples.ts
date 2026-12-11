// Folder sample thumbnail pipeline for file-grid cards.
//
// Folder cards can borrow a thumbnail from a representative child file. This
// hook owns sample discovery, cache invalidation, and sample thumbnail requests
// so the main grid thumbnail hook only coordinates high-level state.
import { useEffect, useMemo, useRef, useState } from "react";

import { listFolderThumbSamplesBatch } from "@/api";
import { folderPathKey } from "@/lib";
import { getDirectoryChildVersion } from "@/modules";
import type { ThumbnailLookup, ThumbnailRequest } from "@/types";

type CachedFolderSample = {
  samplePath: string | null;
  version: number;
};

type UseGridFolderSamplesOptions = {
  viewKey: string;
  folderPaths: string[];
  interactionActive: boolean;
  loading: boolean;
  onRequestThumbs: (requests: ThumbnailRequest[]) => void;
  thumbnailFolders: boolean;
  thumbnailSvgs: boolean;
  thumbnailVideos: boolean;
  thumbnailsEnabled: boolean;
  thumbResetKey?: string;
  thumbSource: ThumbnailLookup;
  directoryChildRevision: number;
};

export type FolderThumbnail = { path: string; url: string };

type GridFolderSamplesState = {
  folderThumbRequestCount: number;
  folderThumbSource: Map<string, FolderThumbnail>;
  samplePathByFolder: ReadonlyMap<string, string>;
};

const FOLDER_SAMPLE_CACHE_LIMIT = 3000;
const FOLDER_SAMPLE_CONCURRENCY = 4;
const FOLDER_SAMPLE_RETRY_LIMIT = 1000;
const FOLDER_SAMPLE_RETRY_BASE_MS = 500;
const FOLDER_SAMPLE_RETRY_MAX_MS = 60_000;

type SampleRequest = { generation: number };
type SampleRetry = { version: number; attempts: number; retryAt: number };

const upsertFolderSample = (
  cache: Map<string, CachedFolderSample>,
  folderKey: string,
  sample: CachedFolderSample,
) => {
  // Refresh insertion order so pruning behaves like a simple LRU.
  if (cache.has(folderKey)) {
    cache.delete(folderKey);
  }
  cache.set(folderKey, sample);
  if (cache.size <= FOLDER_SAMPLE_CACHE_LIMIT) return;
  const oldestKey = cache.keys().next().value as string | undefined;
  if (!oldestKey) return;
  cache.delete(oldestKey);
};

export const useGridFolderSamples = ({
  viewKey,
  folderPaths,
  interactionActive,
  loading,
  onRequestThumbs,
  thumbnailFolders,
  thumbnailSvgs,
  thumbnailVideos,
  thumbnailsEnabled,
  thumbResetKey,
  thumbSource,
  directoryChildRevision,
}: UseGridFolderSamplesOptions): GridFolderSamplesState => {
  const [folderSampleByPath, setFolderSampleByPath] = useState<Map<string, CachedFolderSample>>(
    new Map(),
  );
  const pendingFolderFetchesRef = useRef<Map<string, SampleRequest>>(new Map());
  const retriesRef = useRef<Map<string, SampleRetry>>(new Map());
  const folderSampleGenerationRef = useRef(0);
  const requestedFolderSampleThumbsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(false);
  const [sampleRevision, setSampleRevision] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; folderSampleGenerationRef.current += 1; };
  }, []);

  useEffect(() => {
    folderSampleGenerationRef.current += 1;
    retriesRef.current.clear();
    requestedFolderSampleThumbsRef.current.clear();
    setFolderSampleByPath(new Map());
  }, [thumbResetKey, thumbnailFolders, thumbnailSvgs, thumbnailVideos]);

  useEffect(() => {
    // A new visit must re-request any samples whose queued renders were retired.
    requestedFolderSampleThumbsRef.current.clear();
  }, [directoryChildRevision, thumbnailsEnabled, viewKey]);

  useEffect(() => { retriesRef.current.clear(); }, [viewKey]);

  useEffect(() => {
    if (!thumbnailsEnabled || !thumbnailFolders || loading || interactionActive) return;
    if (folderPaths.length === 0) return;
    const pending = pendingFolderFetchesRef.current;
    const retries = retriesRef.current;
    const now = performance.now();
    let nextRetry = Infinity;
    for (const path of folderPaths) {
      const key = folderPathKey(path);
      if (!key || pending.has(key)) continue;
      const version = getDirectoryChildVersion(path);
      if (folderSampleByPath.get(key)?.version === version) { retries.delete(key); continue; }
      let retry = retries.get(key);
      if (retry && retry.version !== version) { retries.delete(key); retry = undefined; }
      if (retry && retry.retryAt > now) { nextRetry = Math.min(nextRetry, retry.retryAt); continue; }
      if (pending.size >= FOLDER_SAMPLE_CONCURRENCY) break;

      const request: SampleRequest = { generation: folderSampleGenerationRef.current };
      pending.set(key, request);
      const finish = (status: "ok" | "empty" | "error", samplePath: string | null) => {
        if (pending.get(key) !== request) return;
        pending.delete(key);
        if (!mountedRef.current) return;
        if (request.generation === folderSampleGenerationRef.current) {
          if (getDirectoryChildVersion(path) !== version) {
            retries.delete(key);
          } else if (status === "error" || (status === "ok" && !samplePath)) {
            const previous = retries.get(key);
            const attempts = previous?.version === version ? previous.attempts + 1 : 1;
            const delay = Math.min(FOLDER_SAMPLE_RETRY_BASE_MS * 2 ** Math.min(attempts - 1, 8), FOLDER_SAMPLE_RETRY_MAX_MS);
            retries.delete(key);
            retries.set(key, { version, attempts, retryAt: performance.now() + delay });
            if (retries.size > FOLDER_SAMPLE_RETRY_LIMIT) retries.delete(retries.keys().next().value!);
          } else {
            retries.delete(key);
            setFolderSampleByPath((previous) => {
              const next = new Map(previous);
              upsertFolderSample(next, key, { samplePath: status === "empty" ? null : samplePath, version });
              return next;
            });
          }
        }
        setSampleRevision(value => value + 1);
      };
      void listFolderThumbSamplesBatch([path], { allowVideos: thumbnailVideos, allowSvgs: thumbnailSvgs })
        .then((results) => {
          const result = results.find(item => folderPathKey(item.folderPath) === key);
          finish(result?.status ?? "error", result?.samplePath?.trim() || null);
        }).catch(() => finish("error", null));
    }
    if (nextRetry !== Infinity) {
      const timer = window.setTimeout(() => setSampleRevision(value => value + 1), Math.max(0, nextRetry - performance.now()));
      return () => window.clearTimeout(timer);
    }
  }, [
    directoryChildRevision,
    folderPaths,
    folderSampleByPath,
    interactionActive,
    loading,
    sampleRevision,
    thumbnailFolders,
    thumbnailSvgs,
    thumbnailVideos,
    thumbnailsEnabled,
    viewKey,
  ]);

  const samplePathByFolder = useMemo(() => {
    const samples = new Map<string, string>();
    if (!thumbnailsEnabled || !thumbnailFolders) return samples;
    for (const folderPath of folderPaths) {
      const folderKey = folderPathKey(folderPath);
      const sample = folderSampleByPath.get(folderKey);
      if (sample?.samplePath && sample.version === getDirectoryChildVersion(folderPath)) {
        samples.set(folderPath, sample.samplePath);
      }
    }
    return samples;
    // directoryChildRevision re-reads getDirectoryChildVersion, which lives outside React.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directoryChildRevision, folderPaths, folderSampleByPath, thumbnailFolders, thumbnailsEnabled]);

  const folderThumbRequests = useMemo(() => {
    if (loading || interactionActive) return [];
    const requests: ThumbnailRequest[] = [];
    for (const path of samplePathByFolder.values()) {
      if (!thumbSource.has(path)) requests.push({ path, size: null, modified: null });
    }
    return requests;
  }, [samplePathByFolder, interactionActive, loading, thumbSource]);

  useEffect(() => {
    // Only deduplicate outstanding samples still on screen. A sample that left
    // the window may have been evicted when its folder next scrolls into view.
    const previous = requestedFolderSampleThumbsRef.current;
    const requested = new Set<string>();
    const missing = folderThumbRequests.filter(({ path }) => {
      if (requested.has(path)) return false;
      requested.add(path);
      return !previous.has(path);
    });
    requestedFolderSampleThumbsRef.current = requested;
    if (missing.length > 0) onRequestThumbs(missing);
  }, [directoryChildRevision, folderThumbRequests, onRequestThumbs, viewKey]);

  const folderThumbSource = useMemo(() => {
    const next = new Map<string, FolderThumbnail>();
    for (const [folderPath, samplePath] of samplePathByFolder) {
      const sampleThumb = thumbSource.get(samplePath);
      if (sampleThumb) next.set(folderPath, { path: samplePath, url: sampleThumb });
    }
    return next;
  }, [samplePathByFolder, thumbSource]);

  return {
    folderThumbRequestCount: folderThumbRequests.length,
    folderThumbSource,
    samplePathByFolder,
  };
};
