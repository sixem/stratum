// Pan and zoom one composited layer. Pointer movement never re-renders the graph.
import { useCallback, useLayoutEffect, useRef } from "react";
import type { PointerEvent } from "react";
import type { Camera, MapNode } from "./model";

// Framing a freshly expanded branch never zooms out past this scale on its own.
const MIN_FRAME_SCALE = 0.55;
// Below this scale, folder names show only for the center, the selection and the node under the pointer or focus.
const COMPACT_SCALE = 0.7;

// Hit targets grow in map space as the map zooms out, so they keep a usable size on screen.
// The glyph (30px) aims for a 20px on-screen radius but stops short of neighbours on the next ring;
// the 19px expand button aims for 18px on screen and stays clear of most of the glyph.
export function hitInsets(scale: number) {
  const glyphRadius = Math.min(29, Math.max(20, 20 / scale));
  const expandGrowth = Math.min(5, Math.max(2, (18 / scale - 19) / 2));
  return { glyph: 15 - glyphRadius, expand: -expandGrowth };
}

export function useMapCamera(snapshot: { camera?: Camera }, nodes: MapNode[]) {
  const viewport = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const pendingBranch = useRef<string | null>(null);
  const motion = useRef<Animation | null>(null);
  const hitScale = useRef(0);
  const stopMotion = useCallback(() => {
    if (!motion.current || !scene.current) return;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(scene.current).transform);
    motion.current.cancel();
    motion.current = null;
    snapshot.camera = { x: matrix.e, y: matrix.f, scale: matrix.a };
    scene.current.style.transform = matrix.toString();
  }, [snapshot]);
  const draw = useCallback((camera: Camera, animate = false) => {
    const layer = scene.current;
    const from = layer && animate ? getComputedStyle(layer).transform : "";
    motion.current?.cancel();
    motion.current = null;
    snapshot.camera = camera;
    if (scene.current) {
      scene.current.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
      if (hitScale.current !== camera.scale) {
        hitScale.current = camera.scale;
        const hits = hitInsets(camera.scale);
        scene.current.style.setProperty("--map-glyph-hit", `${hits.glyph}px`);
        scene.current.style.setProperty("--map-expand-hit", `${hits.expand}px`);
        scene.current.toggleAttribute("data-compact", camera.scale < COMPACT_SCALE);
      }
    }
    if (animate && layer && from !== "none" && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const animation = layer.animate([{ transform: from }, { transform: layer.style.transform }],
        { duration: 220, easing: "cubic-bezier(.2,.75,.2,1)" });
      motion.current = animation;
      animation.onfinish = () => { if (motion.current === animation) motion.current = null; };
    }
    const percent = `${Math.round(camera.scale * 100)}%`;
    if (readout.current && readout.current.textContent !== percent) readout.current.textContent = percent;
  }, [snapshot]);
  const fit = useCallback((minimumScale = 0) => {
    const el = viewport.current;
    if (!el?.clientWidth || !el.clientHeight) return;
    const left = Math.min(...nodes.map(n => n.x)) - 90, right = Math.max(...nodes.map(n => n.x)) + 90;
    const top = Math.min(...nodes.map(n => n.y)) - 28, bottom = Math.max(...nodes.map(n => n.y)) + 60;
    const scale = Math.max(minimumScale, Math.min(1.15, Math.max(1, el.clientWidth - 32) / (right - left),
      Math.max(1, el.clientHeight - 54) / (bottom - top)));
    const centerRoot = minimumScale > 0;
    draw({ x: (el.clientWidth - (centerRoot ? 0 : (left + right) * scale)) / 2,
      y: (el.clientHeight - 30 - (centerRoot ? 0 : (top + bottom) * scale)) / 2, scale }, !centerRoot);
  }, [nodes, draw]);
  useLayoutEffect(() => {
    if (!snapshot.camera) fit(0.75);
    else if (!scene.current?.style.transform) draw(snapshot.camera);
    const target = nodes.find(node => node.path === pendingBranch.current);
    const el = viewport.current, camera = snapshot.camera;
    if (!target?.page || target.loading || !el || !camera) return;
    pendingBranch.current = null;
    const group = nodes.filter(node => node === target || node.parent === target);
    const left = Math.min(...group.map(n => n.x)) - 80, right = Math.max(...group.map(n => n.x)) + 80;
    const top = Math.min(...group.map(n => n.y)) - 24, bottom = Math.max(...group.map(n => n.y)) + 52;
    const w = el.clientWidth, h = Math.max(1, el.clientHeight - 38);
    if (left * camera.scale + camera.x >= 0 && right * camera.scale + camera.x <= w &&
        top * camera.scale + camera.y >= 0 && bottom * camera.scale + camera.y <= h) return;
    // Zoom out only as far as the new branch needs (never below a readable floor), keeping the
    // expanded folder where it was on screen, then pan the least distance that brings the branch into view.
    const scale = Math.min(camera.scale, Math.max(Math.min(camera.scale, MIN_FRAME_SCALE),
      w / (right - left), h / (bottom - top)));
    const pan = (low: number, high: number, anchor: number, offset: number, size: number) => {
      const start = offset + anchor * (camera.scale - scale);
      const a = low * scale + start, b = high * scale + start;
      if (b - a > size) return start + (size - a - b) / 2;
      return start - Math.min(0, a) - Math.max(0, b - size);
    };
    draw({ scale, x: pan(left, right, target.x, camera.x, w), y: pan(top, bottom, target.y, camera.y, h) }, true);
  }, [nodes, draw, fit, snapshot]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    let width = el.clientWidth, height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h || (w === width && h === height)) return;
      stopMotion();
      const camera = snapshot.camera;
      if (camera) draw({ ...camera, x: camera.x + (w - width) / 2, y: camera.y + (h - height) / 2 });
      width = w; height = h;
    });
    observer.observe(el);
    return () => { observer.disconnect(); motion.current?.cancel(); };
  }, [snapshot, draw, stopMotion]);
  const zoom = useCallback((factor: number, x?: number, y?: number) => {
    pendingBranch.current = null;
    stopMotion();
    const el = viewport.current, camera = snapshot.camera;
    if (!el || !camera) return;
    const px = x ?? el.clientWidth / 2, py = y ?? el.clientHeight / 2;
    const scale = Math.max(Math.min(0.2, camera.scale), Math.min(2.5, camera.scale * factor));
    const ratio = scale / camera.scale;
    draw({ x: px + (camera.x - px) * ratio, y: py + (camera.y - py) * ratio, scale });
  }, [snapshot, draw, stopMotion]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const rect = el.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1);
      zoom(Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.002), event.clientX - rect.left, event.clientY - rect.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoom]);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest("button") || drag.current) return;
    pendingBranch.current = null;
    stopMotion();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.panning = "true";
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const onPointerMove = (event: PointerEvent) => {
    const start = drag.current, camera = snapshot.camera;
    if (!start || start.id !== event.pointerId || !camera) return;
    draw({ ...camera, x: camera.x + event.clientX - start.x, y: camera.y + event.clientY - start.y });
    start.x = event.clientX;
    start.y = event.clientY;
  };
  const onLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.panning;
  };
  const centerRoot = () => {
    pendingBranch.current = null;
    const el = viewport.current;
    if (el && snapshot.camera) draw({ ...snapshot.camera, x: el.clientWidth / 2, y: (el.clientHeight - 30) / 2 }, true);
  };
  const reveal = (node: MapNode) => {
    const el = viewport.current, camera = snapshot.camera;
    if (!el || !camera) return;
    const x = camera.x + node.x * camera.scale, y = camera.y + node.y * camera.scale;
    if (x < 60 || x > el.clientWidth - 60 || y < 22 || y > el.clientHeight - 65) {
      draw({ ...camera, x: el.clientWidth / 2 - node.x * camera.scale, y: el.clientHeight / 2 - node.y * camera.scale }, true);
    }
  };
  return { viewport, scene, readout, fit, zoom, reveal, centerRoot, frameBranch: (path: string | null) => { pendingBranch.current = path; }, onPointerDown, onPointerMove, onLostPointerCapture };
}
