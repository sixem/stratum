// Keep exactly one playback element attached to the current preview grant.
import { useCallback, useEffect, useLayoutEffect } from "react";
import type { CSSProperties, RefObject, SyntheticEvent } from "react";
import { AudioPreviewSpectrum } from "./AudioPreviewSpectrum";
import { cancelPreviewSeek } from "./previewSeek";

type Props = {
  src: string;
  audio: boolean;
  analyseAudio: boolean;
  ready: boolean;
  mediaAutoplay: boolean;
  mediaStyle: CSSProperties;
  mediaVolume: number;
  mediaMuted: boolean;
  mediaRef: RefObject<HTMLMediaElement | null>;
  onMetadata: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onData: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onPlay: () => void;
  onPause: () => void;
  onError: () => void;
};

export const PreviewPlaybackMedia = ({
  src, audio, analyseAudio, ready, mediaAutoplay, mediaStyle, mediaVolume, mediaMuted, mediaRef,
  onMetadata, onData, onPlay, onPause, onError,
}: Props) => {
  const attach = useCallback((element: HTMLMediaElement | null) => {
    mediaRef.current = element;
  }, [mediaRef]);

  useLayoutEffect(() => {
    if (mediaRef.current) {
      mediaRef.current.volume = mediaVolume;
      mediaRef.current.muted = mediaMuted;
    }
  }, [mediaRef, mediaVolume, mediaMuted]);

  useLayoutEffect(() => {
    const element = mediaRef.current;
    if (!element) return;
    element.src = src;
    return () => {
      cancelPreviewSeek(element);
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [mediaRef, src]);

  useEffect(() => {
    const element = mediaRef.current;
    if (mediaAutoplay && element?.paused) void element.play().catch(() => {});
  }, [mediaAutoplay, mediaRef, src]);

  const events = { onLoadedMetadata: onMetadata, onLoadedData: onData, onPlay, onPause, onEnded: onPause, onError };
  return audio ? (
    <>
      <audio
        ref={attach}
        hidden
        preload="metadata"
        autoPlay={mediaAutoplay}
        muted={mediaMuted}
        crossOrigin={analyseAudio ? "anonymous" : undefined}
        {...events}
      />
      {analyseAudio ? <AudioPreviewSpectrum mediaRef={mediaRef} /> : null}
    </>
  ) : (
    <video
      ref={attach}
      className="quick-preview-media is-video"
      playsInline
      preload="metadata"
      autoPlay={mediaAutoplay}
      muted={mediaMuted}
      loop
      draggable={false}
      data-ready={ready ? "true" : "false"}
      style={mediaStyle}
      {...events}
    />
  );
};
