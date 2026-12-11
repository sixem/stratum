// Shared audio and video timeline for preview mode.
// Move the progress fill and hover timestamp without rendering React on every frame.
import { useEffect, useRef, useState } from "react";
import { previewSeekTime, seekPreviewMedia } from "./previewSeek";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";

type QuickPreviewTimelineProps = {
  mediaRef: RefObject<HTMLMediaElement | null>;
  mediaKey: string;
  open: boolean;
  disabled: boolean;
  onCommitSeek?: (seconds: number) => void;
};

type TimelineLabels = {
  current: string;
  remaining: string;
  now: number;
  max: number;
};

type PointerPosition = {
  offset: number;
  width: number;
  time: number;
  duration: number;
  inside: boolean;
};

const LABEL_UPDATE_MS = 100;
const ARROW_STEP_SECONDS = 5;
const DECODER_DRIFT_THRESHOLD = 0.2;
const HOVER_TEXT_GAP = 6;
const HOVER_EDGE_PADDING = 4;

const clamp = (value: number, min: number, max: number) => {
  if (value < min) return min;
  if (value > max) return max;
  return value;
};

const formatMediaTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;
  const padded = remaining.toString().padStart(2, "0");
  const paddedMinutes = minutes.toString().padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${paddedMinutes}:${padded}`;
  }
  return `${paddedMinutes}:${padded}`;
};

const resolveDuration = (media: HTMLMediaElement | null) => {
  if (!media) return 0;
  const duration = media.duration;
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return duration;
};

export const QuickPreviewTimeline = ({
  mediaRef,
  mediaKey,
  open,
  disabled,
  onCommitSeek,
}: QuickPreviewTimelineProps) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hoverTimeRef = useRef<HTMLSpanElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const progressRef = useRef<number>(-1);
  const lastLabelUpdateRef = useRef(0);
  const durationRef = useRef(0);
  const displayRef = useRef(0);
  const dragPointerIdRef = useRef<number | null>(null);
  const playheadAnchorRef = useRef({ time: 0, perf: 0 });
  const [labels, setLabels] = useState<TimelineLabels>({
    current: "00:00",
    remaining: "00:00",
    now: 0,
    max: 0,
  });
  const writeProgress = (time: number, duration: number) => {
    const root = rootRef.current;
    if (!root) return;
    const progress = duration > 0 ? clamp(time / duration, 0, 1) : 0;
    if (Math.abs(progressRef.current - progress) < 0.00001) return;
    progressRef.current = progress;
    root.style.setProperty("--preview-seek-progress", String(progress));
  };

  const syncDisplay = (time: number, duration: number, forceLabel = false) => {
    const clampedDuration = Math.max(0, duration);
    const clampedTime = clampedDuration > 0 ? clamp(time, 0, clampedDuration) : 0;
    displayRef.current = clampedTime;
    durationRef.current = clampedDuration;
    writeProgress(clampedTime, clampedDuration);

    const now = performance.now();
    if (!forceLabel && now - lastLabelUpdateRef.current < LABEL_UPDATE_MS) {
      return;
    }
    lastLabelUpdateRef.current = now;
    const nextLabels: TimelineLabels = {
      current: formatMediaTime(clampedTime),
      remaining: formatMediaTime(Math.max(0, clampedDuration - clampedTime)),
      now: clampedTime,
      max: clampedDuration,
    };
    setLabels((prev) => {
      if (
        prev.current === nextLabels.current &&
        prev.remaining === nextLabels.remaining &&
        Math.abs(prev.now - nextLabels.now) < 0.001 &&
        Math.abs(prev.max - nextLabels.max) < 0.001
      ) {
        return prev;
      }
      return nextLabels;
    });
  };

  const commitSeek = (time: number) => {
    const media = mediaRef.current;
    const duration = resolveDuration(media);
    if (!media || duration <= 0) return;
    const target = clamp(time, 0, duration);
    seekPreviewMedia(media, target);
    playheadAnchorRef.current = { time: target, perf: performance.now() };
    onCommitSeek?.(target);
    syncDisplay(target, duration, true);
  };

  const resolvePointerPosition = (event: ReactPointerEvent<HTMLDivElement>): PointerPosition | null => {
    const duration = durationRef.current;
    if (disabled || duration <= 0) return null;
    const track = event.currentTarget;
    const width = track.clientWidth;
    if (width <= 0) return null;
    const rect = track.getBoundingClientRect();
    const { clientX, clientY } = event;
    const offset = clamp(clientX - rect.left - track.clientLeft, 0, width);
    const inside = clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom;
    return { offset, width, time: offset / width * duration, duration, inside };
  };

  const showHoverTime = ({ offset, width, time }: PointerPosition) => {
    const label = hoverTimeRef.current;
    if (!label) return;
    const text = formatMediaTime(time);
    if (label.textContent !== text) label.textContent = text;
    label.hidden = false;

    // Place the text next to the pointer and reserve room for its actual width.
    const labelWidth = label.offsetWidth;
    const leftOfPointer = offset - HOVER_TEXT_GAP - labelWidth;
    const left = leftOfPointer >= HOVER_EDGE_PADDING ? leftOfPointer : offset + HOVER_TEXT_GAP;
    const maxLeft = Math.max(HOVER_EDGE_PADDING, width - labelWidth - HOVER_EDGE_PADDING);
    label.style.setProperty("--preview-seek-hover-left", `${clamp(left, HOVER_EDGE_PADDING, maxLeft)}px`);
  };

  const hideHoverTime = () => {
    if (hoverTimeRef.current) hoverTimeRef.current.hidden = true;
  };

  const endDrag = () => {
    const pointerId = dragPointerIdRef.current;
    if (pointerId == null) return;
    dragPointerIdRef.current = null;
    const root = rootRef.current;
    if (root?.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
  };

  const cancelInteraction = () => {
    hideHoverTime();
    if (dragPointerIdRef.current == null) return;
    endDrag();
    const media = mediaRef.current;
    syncDisplay(media ? previewSeekTime(media) : 0, resolveDuration(media), true);
  };

  useEffect(() => {
    cancelInteraction();
    const media = mediaRef.current;
    if (!open || disabled || !media || !mediaKey) {
      playheadAnchorRef.current = { time: 0, perf: 0 };
      syncDisplay(0, 0, true);
      return;
    }

    const canAnimate = () => !document.hidden && !media.paused && !media.ended &&
      media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
    const syncClock = () => {
      const duration = resolveDuration(media);
      const time = clamp(previewSeekTime(media), 0, duration);
      playheadAnchorRef.current = { time, perf: performance.now() };
      if (dragPointerIdRef.current == null) syncDisplay(time, duration, true);
    };
    const stopFrames = () => {
      if (rafRef.current == null) return;
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
    const tick = (now: number) => {
      rafRef.current = null;
      if (!canAnimate()) return;
      if (dragPointerIdRef.current == null) {
        // Smooth the playhead between decoder updates, only while playing.
        const duration = resolveDuration(media);
        const raw = clamp(previewSeekTime(media), 0, duration);
        const anchor = playheadAnchorRef.current;
        const rate = media.playbackRate > 0 ? media.playbackRate : 1;
        const projected = clamp(anchor.time + ((now - anchor.perf) / 1000) * rate, 0, duration);
        if (Math.abs(raw - projected) > DECODER_DRIFT_THRESHOLD || raw > projected) {
          playheadAnchorRef.current = { time: raw, perf: now };
          syncDisplay(raw, duration);
        } else {
          syncDisplay(projected, duration);
        }
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };
    const startFrames = () => {
      syncClock();
      if (rafRef.current == null && canAnimate()) rafRef.current = window.requestAnimationFrame(tick);
    };
    const settle = () => {
      stopFrames();
      syncClock();
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    // Update from media events while paused, loading or hidden.
    for (const event of ["loadedmetadata", "durationchange", "ratechange"]) {
      media.addEventListener(event, syncClock, { signal });
    }
    for (const event of ["pause", "ended", "waiting", "seeking", "error", "emptied"]) {
      media.addEventListener(event, settle, { signal });
    }
    media.addEventListener("playing", startFrames, { signal });
    media.addEventListener("seeked", startFrames, { signal });
    window.addEventListener("blur", cancelInteraction, { signal });
    document.addEventListener("visibilitychange", () => document.hidden ? settle() : startFrames(), { signal });
    startFrames();
    return () => {
      listeners.abort();
      stopFrames();
    };
    // syncDisplay and cancelInteraction only touch refs and the DOM, so a newer
    // render's copy behaves the same and the media listeners need not be rebound.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, mediaKey, mediaRef, open]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragPointerIdRef.current != null) return;
    const position = resolvePointerPosition(event);
    if (!position) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    dragPointerIdRef.current = event.pointerId;
    showHoverTime(position);
    syncDisplay(position.time, position.duration, true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointerId = dragPointerIdRef.current;
    if (pointerId != null && pointerId !== event.pointerId) return;
    if (pointerId == null && event.pointerType === "touch") return;
    const position = resolvePointerPosition(event);
    if (!position) return;
    showHoverTime(position);
    if (pointerId != null) syncDisplay(position.time, position.duration);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== event.pointerId) return;
    const position = resolvePointerPosition(event);
    if (!position) {
      cancelInteraction();
      return;
    }
    endDrag();
    commitSeek(position.time);
    if (position.inside && event.pointerType !== "touch") {
      showHoverTime(position);
    } else {
      hideHoverTime();
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current === event.pointerId) cancelInteraction();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const duration = durationRef.current;
    if (duration <= 0) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;

    event.preventDefault();
    event.stopPropagation();

    const current = displayRef.current;
    const delta = event.key === "ArrowLeft" ? -ARROW_STEP_SECONDS : ARROW_STEP_SECONDS;
    commitSeek(current + delta);
  };

  const seekDisabled = disabled || labels.max <= 0;
  const ariaValueText = `${labels.current} elapsed, ${labels.remaining} remaining`;

  return (
    <div className="quick-preview-timeline-shell">
      <div className="quick-preview-control-time quick-preview-control-time-current">
        {labels.current}
      </div>
      <div
        className={`quick-preview-timeline${seekDisabled ? " is-disabled" : ""}`}
        ref={rootRef}
        role="slider"
        aria-label="Playback position"
        aria-disabled={seekDisabled || undefined}
        aria-valuemin={0}
        aria-valuemax={seekDisabled ? 0 : labels.max}
        aria-valuenow={seekDisabled ? 0 : labels.now}
        aria-valuetext={ariaValueText}
        tabIndex={seekDisabled ? -1 : 0}
        onPointerEnter={handlePointerMove}
        onPointerLeave={() => {
          if (dragPointerIdRef.current == null) hideHoverTime();
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onKeyDown={handleKeyDown}
      >
        <span className="quick-preview-timeline-hover-time" ref={hoverTimeRef} aria-hidden="true" hidden />
      </div>
      <div className="quick-preview-control-time quick-preview-control-time-remaining">
        -{labels.remaining}
      </div>
    </div>
  );
};
