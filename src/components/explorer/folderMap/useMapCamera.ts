// Pan and zoom one composited layer. Pointer movement never re-renders the graph.
import { useCallback, useLayoutEffect, useRef } from "react";
import type { PointerEvent } from "react";
import type { Camera, MapNode } from "./model";

export function useMapCamera(snapshot: { camera?: Camera }, nodes: MapNode[]) {
  const viewport = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const draw = useCallback((camera: Camera) => {
    snapshot.camera = camera;
    if (scene.current) scene.current.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
    if (readout.current) readout.current.textContent = `${Math.round(camera.scale * 100)}%`;
  }, [snapshot]);
  const fit = useCallback((minimumScale = 0) => {
    const el = viewport.current;
    if (!el?.clientWidth || !el.clientHeight) return;
    const left = -90, right = Math.max(...nodes.map(n => n.x)) + 90;
    const top = Math.min(...nodes.map(n => n.y)) - 28, bottom = Math.max(...nodes.map(n => n.y)) + 60;
    const scale = Math.max(minimumScale, Math.min(1.15, Math.max(1, el.clientWidth - 32) / (right - left),
      Math.max(1, el.clientHeight - 54) / (bottom - top)));
    draw({ x: (el.clientWidth - (left + right) * scale) / 2, y: (el.clientHeight - 30 - (top + bottom) * scale) / 2, scale });
  }, [nodes, draw]);
  useLayoutEffect(() => {
    if (snapshot.camera) draw(snapshot.camera);
    else fit(0.85);
  }, [draw, fit, snapshot]);
  const zoom = useCallback((factor: number, x?: number, y?: number) => {
    const el = viewport.current, camera = snapshot.camera;
    if (!el || !camera) return;
    const px = x ?? el.clientWidth / 2, py = y ?? el.clientHeight / 2;
    const scale = Math.max(Math.min(0.2, camera.scale), Math.min(2.5, camera.scale * factor));
    const ratio = scale / camera.scale;
    draw({ x: px + (camera.x - px) * ratio, y: py + (camera.y - py) * ratio, scale });
  }, [snapshot, draw]);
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
  const reveal = (node: MapNode) => {
    const el = viewport.current, camera = snapshot.camera;
    if (!el || !camera) return;
    const x = camera.x + node.x * camera.scale, y = camera.y + node.y * camera.scale;
    if (x < 60 || x > el.clientWidth - 60 || y < 22 || y > el.clientHeight - 65) {
      draw({ ...camera, x: el.clientWidth / 2 - node.x * camera.scale, y: el.clientHeight / 2 - node.y * camera.scale });
    }
  };
  return { viewport, scene, readout, fit, zoom, reveal, onPointerDown, onPointerMove, onLostPointerCapture };
}
