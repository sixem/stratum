// Owns media element lifecycle, metadata synchronization, and external
// open/reveal actions for the quick preview overlay.
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  RefObject,
  SyntheticEvent as ReactSyntheticEvent,
} from "react";
import type { QuickPreviewLoadState } from "./quickPreviewDerivedState";

type UsePreviewMediaLifecycleOptions = {
  open: boolean;
  path: string | null;
  src: string;
  previewSessionKey: string;
  mediaRef: RefObject<HTMLMediaElement | null>;
  resetViewport: () => void;
  fitMediaToViewport: (width: number, height: number) => void;
  canUseExternalActions: boolean;
};

export const usePreviewMediaLifecycle = ({
  open,
  path,
  src,
  previewSessionKey,
  mediaRef,
  resetViewport,
  fitMediaToViewport,
  canUseExternalActions,
}: UsePreviewMediaLifecycleOptions) => {
  const previewSessionRef = useRef("");
  const loadedSrcRef = useRef<string | null>(null);
  const loadStateRef = useRef<QuickPreviewLoadState>("loading");
  const [loadState, setLoadState] = useState<QuickPreviewLoadState>("loading");
  const [mediaSize, setMediaSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [mediaPaused, setMediaPaused] = useState(true);
  const [externalActionError, setExternalActionError] = useState<string | null>(null);

  const setLoadStateIfChanged = useCallback((next: QuickPreviewLoadState) => {
    if (loadStateRef.current === next) return;
    loadStateRef.current = next;
    setLoadState(next);
  }, []);

  const setMediaSizeIfChanged = useCallback(
    (next: { width: number; height: number } | null) => {
      setMediaSize((prev) => {
        if (prev == null && next == null) return prev;
        if (prev && next && prev.width === next.width && prev.height === next.height) {
          return prev;
        }
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    if (previewSessionRef.current === previewSessionKey) return;
    previewSessionRef.current = previewSessionKey;

    if (!open) return;
    resetViewport();
    setLoadStateIfChanged("loading");
    setMediaSizeIfChanged(null);
    setMediaPaused(true);
    loadedSrcRef.current = null;
    setExternalActionError((prev) => (prev == null ? prev : null));
  }, [
    open,
    previewSessionKey,
    resetViewport,
    setLoadStateIfChanged,
    setMediaSizeIfChanged,
  ]);

  const handlePlaybackPlay = useCallback(() => setMediaPaused(false), []);

  const handlePlaybackPause = useCallback(() => setMediaPaused(true), []);

  const handleTogglePlayback = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    if (media.paused) {
      void media.play().catch(() => {});
    } else {
      media.pause();
    }
  }, [mediaRef]);

  const handleImageLoad = useCallback(
    (event: ReactSyntheticEvent<HTMLImageElement>) => {
      const target = event.currentTarget;
      const naturalWidth = target.naturalWidth || target.width;
      const naturalHeight = target.naturalHeight || target.height;
      if (naturalWidth > 0 && naturalHeight > 0) {
        fitMediaToViewport(naturalWidth, naturalHeight);
        setMediaSizeIfChanged({ width: naturalWidth, height: naturalHeight });
      }
      loadedSrcRef.current = src || null;
      setLoadStateIfChanged("ready");
    },
    [fitMediaToViewport, setLoadStateIfChanged, setMediaSizeIfChanged, src],
  );

  const syncPlaybackMetadata = useCallback(
    (media: HTMLMediaElement, hasFrame = media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) => {
      const video = media instanceof HTMLVideoElement;
      setMediaPaused(media.paused);
      // Metadata can arrive before the video has a frame to display.
      if (video && !hasFrame) return;
      if (loadedSrcRef.current === src && loadStateRef.current === "ready") return;
      if (video && media.videoWidth > 0 && media.videoHeight > 0) {
        fitMediaToViewport(media.videoWidth, media.videoHeight);
        setMediaSizeIfChanged({ width: media.videoWidth, height: media.videoHeight });
      }
      loadedSrcRef.current = src || null;
      setLoadStateIfChanged("ready");
    },
    [
      fitMediaToViewport,
      setLoadStateIfChanged,
      setMediaSizeIfChanged,
      src,
    ],
  );

  // If metadata was already available before React observed loadedmetadata,
  // synchronize state from the current element to avoid a stuck loading mask.
  useEffect(() => {
    if (!open || !src) return;
    const media = mediaRef.current;
    if (media && media.readyState >= HTMLMediaElement.HAVE_METADATA) syncPlaybackMetadata(media);
  }, [mediaRef, open, src, syncPlaybackMetadata]);

  const handlePlaybackMetadata = useCallback(
    (event: ReactSyntheticEvent<HTMLMediaElement>) => {
      syncPlaybackMetadata(event.currentTarget);
    },
    [syncPlaybackMetadata],
  );

  const handlePlaybackData = useCallback(
    (event: ReactSyntheticEvent<HTMLMediaElement>) => {
      syncPlaybackMetadata(event.currentTarget, true);
    },
    [syncPlaybackMetadata],
  );

  const handleMediaError = useCallback(() => {
    loadedSrcRef.current = null;
    setMediaPaused(true);
    setLoadStateIfChanged("error");
  }, [setLoadStateIfChanged]);

  const handleOpenExternal = useCallback(async () => {
    if (!path || !canUseExternalActions) return;
    setExternalActionError(null);
    try {
      await openPath(path);
    } catch {
      setExternalActionError("Unable to open this file with the system default app.");
    }
  }, [canUseExternalActions, path]);

  const handleRevealExternal = useCallback(async () => {
    if (!path || !canUseExternalActions) return;
    setExternalActionError(null);
    try {
      await revealItemInDir(path);
    } catch {
      setExternalActionError("Unable to reveal this file in your system file explorer.");
    }
  }, [canUseExternalActions, path]);

  return {
    loadState,
    loadedSrc: loadedSrcRef.current,
    mediaSize,
    mediaPaused,
    externalActionError,
    handlePlaybackPlay,
    handlePlaybackPause,
    handleTogglePlayback,
    handleImageLoad,
    handlePlaybackMetadata,
    handlePlaybackData,
    handleMediaError,
    handleOpenExternal,
    handleRevealExternal,
  };
};
