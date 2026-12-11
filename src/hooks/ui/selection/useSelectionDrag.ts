// Rectangle selection by dragging across empty space in a file view. The
// gesture is tracked here; geometry is in selectionDragMath.ts and DOM reads
// are in selectionDragDom.ts.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { makeDebug } from "@/lib";
import { collectItemRects, measureGrid, selectionDragBlocker } from "./selectionDragDom";
import {
  buildLayoutSnapshot,
  computeDragSelectionGeometry,
  resolveSelectionUpdate,
  selectPathsFromDomRects,
  selectPathsFromLayoutSnapshot,
} from "./selectionDragMath";
import type {
  CachedSelectionItem,
  LayoutSnapshot,
  SelectionBox,
  SelectionLayout,
} from "./selectionDragMath";

export type { SelectionBox, SelectionLayout } from "./selectionDragMath";

type CacheState = {
  items: CachedSelectionItem[];
  scrollTop: number;
  scrollLeft: number;
};

type SelectionDragOptions = {
  selected: Set<string>;
  setSelection: (paths: string[], anchor?: string) => void;
  clearSelection: () => void;
  itemSelector: string;
  canSelectPath: (path: string) => boolean;
  layout?: SelectionLayout;
};

type DragState = {
  active: boolean;
  dragging: boolean;
  addMode: boolean;
  // Store pointer coordinates in viewport space (clientX/clientY).
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  // Capture scroll offsets at drag start so scroll-driven selection can expand.
  startScrollLeft: number;
  startScrollTop: number;
  layoutSnapshot: LayoutSnapshot | null;
};

const DRAG_THRESHOLD = 4;
const log = makeDebug("selection");

export const useSelectionDrag = (
  ref: RefObject<HTMLElement | null>,
  { selected, setSelection, clearSelection, itemSelector, canSelectPath, layout }: SelectionDragOptions,
) => {
  const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const selectedRef = useRef(selected);
  const setSelectionRef = useRef(setSelection);
  const clearSelectionRef = useRef(clearSelection);
  const canSelectPathRef = useRef(canSelectPath);
  const layoutRef = useRef<SelectionLayout | undefined>(layout);
  // Cache item rects during a drag so we avoid repeated DOM queries.
  const cacheRef = useRef<CacheState | null>(null);
  const dragRef = useRef<DragState>({
    active: false,
    dragging: false,
    addMode: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startScrollLeft: 0,
    startScrollTop: 0,
    layoutSnapshot: null,
  });
  const baseSelectionRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  useEffect(() => {
    setSelectionRef.current = setSelection;
  }, [setSelection]);

  useEffect(() => {
    clearSelectionRef.current = clearSelection;
  }, [clearSelection]);

  useLayoutEffect(() => {
    layoutRef.current = layout;
    // A scroll can release a pending row while the pointer is still down.
    const snapshot = dragRef.current.layoutSnapshot;
    if (layout && snapshot?.kind === layout.kind) snapshot.items = layout.items;
  }, [layout]);

  useEffect(() => {
    // Job state can change during a drag without changing its layout snapshot.
    canSelectPathRef.current = canSelectPath;
  }, [canSelectPath]);

  // Convert the current drag gesture into a visible box and the matching paths.
  const updateSelection = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const drag = dragRef.current;
    if (!drag.active || !drag.dragging) return;

    const dragRoot = element.closest(".main") as HTMLElement | null;
    const elementBounds = element.getBoundingClientRect();
    const selectionGeometry = computeDragSelectionGeometry({
      dragBounds: (dragRoot ?? element).getBoundingClientRect(),
      elementBounds,
      startX: drag.startX,
      startY: drag.startY,
      lastX: drag.lastX,
      lastY: drag.lastY,
      startScrollLeft: drag.startScrollLeft,
      startScrollTop: drag.startScrollTop,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
    });

    setSelectionBox(selectionGeometry.selectionBox);

    let orderedPaths: string[] = [];
    if (drag.layoutSnapshot) {
      orderedPaths = selectPathsFromLayoutSnapshot(
        drag.layoutSnapshot,
        selectionGeometry.contentRect,
        canSelectPathRef.current,
      );
    } else {
      const cached = cacheRef.current;
      if (
        !cached ||
        cached.scrollTop !== element.scrollTop ||
        cached.scrollLeft !== element.scrollLeft
      ) {
        cacheRef.current = {
          items: collectItemRects(element, itemSelector),
          scrollTop: element.scrollTop,
          scrollLeft: element.scrollLeft,
        };
      }

      orderedPaths = selectPathsFromDomRects(
        cacheRef.current?.items ?? [],
        selectionGeometry.viewportRect,
        canSelectPathRef.current,
      );
    }

    const nextSelection = resolveSelectionUpdate({
      addMode: drag.addMode,
      orderedPaths,
      baseSelection: baseSelectionRef.current,
      currentSelection: selectedRef.current,
    });

    if (nextSelection.kind === "noop") {
      return;
    }

    if (log.enabled) {
      log(
        "update: setSelection add=%s count=%d",
        drag.addMode ? "yes" : "no",
        nextSelection.paths.length,
      );
    }
    setSelectionRef.current(nextSelection.paths, nextSelection.anchor);
  }, [itemSelector, ref]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const dragRoot = element.closest(".main") as HTMLElement | null;
    const dragElement = dragRoot ?? element;

    const resetDrag = (clear: boolean, reason: string) => {
      if (log.enabled) {
        log(
          "reset: reason=%s clear=%s dragging=%s",
          reason,
          clear ? "yes" : "no",
          dragRef.current.dragging ? "yes" : "no",
        );
      }
      dragRef.current.active = false;
      dragRef.current.dragging = false;
      dragRef.current.layoutSnapshot = null;
      setSelectionBox(null);
      cacheRef.current = null;
      if (rafRef.current != null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (
        pointerIdRef.current != null &&
        dragElement.hasPointerCapture(pointerIdRef.current)
      ) {
        dragElement.releasePointerCapture(pointerIdRef.current);
      }
      pointerIdRef.current = null;
      if (clear) {
        clearSelectionRef.current();
      }
    };

    const scheduleUpdate = () => {
      if (rafRef.current != null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        updateSelection();
      });
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const blocker = selectionDragBlocker(element, target, event, itemSelector);
      if (blocker) {
        if (log.enabled) log("pointerdown ignored: %s", blocker);
        return;
      }

      if (log.enabled) {
        log(
          "pointerdown: add=%s id=%s",
          event.ctrlKey || event.metaKey || event.altKey ? "yes" : "no",
          event.pointerId,
        );
      }

      dragRef.current = {
        active: true,
        dragging: false,
        addMode: event.ctrlKey || event.metaKey || event.altKey,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        startScrollLeft: element.scrollLeft,
        startScrollTop: element.scrollTop,
        layoutSnapshot: null,
      };
      baseSelectionRef.current = new Set(selectedRef.current);
      const layout = layoutRef.current;
      if (layout) {
        dragRef.current.layoutSnapshot = buildLayoutSnapshot(
          layout,
          layout.kind === "grid" ? measureGrid(element) : undefined,
        );
      } else {
        dragRef.current.layoutSnapshot = null;
      }
      cacheRef.current = null;
      pointerIdRef.current = event.pointerId;
      dragElement.setPointerCapture(event.pointerId);
      event.preventDefault();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerIdRef.current) return;
      const drag = dragRef.current;
      if (!drag.active) return;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      const dx = Math.abs(drag.lastX - drag.startX);
      const dy = Math.abs(drag.lastY - drag.startY);
      if (!drag.dragging && dx < DRAG_THRESHOLD && dy < DRAG_THRESHOLD) {
        return;
      }
      if (!drag.dragging && log.enabled) {
        log("drag-start: dx=%d dy=%d", Math.round(dx), Math.round(dy));
      }
      drag.dragging = true;
      scheduleUpdate();
    };

    // A press on empty space that never became a drag clears the selection.
    const finishPointer = (reason: string) => (event: PointerEvent) => {
      if (event.pointerId !== pointerIdRef.current) return;
      const drag = dragRef.current;
      const wasDragging = drag.dragging;
      resetDrag(false, reason);
      if (!wasDragging && !drag.addMode) {
        clearSelectionRef.current();
      }
    };
    const handlePointerUp = finishPointer("pointer-up");
    const handlePointerCancel = finishPointer("pointer-cancel");

    // Scrolling during a drag grows the rectangle with the content.
    const handleScroll = () => {
      if (!dragRef.current.active) return;
      scheduleUpdate();
    };

    dragElement.addEventListener("pointerdown", handlePointerDown);
    dragElement.addEventListener("pointermove", handlePointerMove);
    dragElement.addEventListener("pointerup", handlePointerUp);
    dragElement.addEventListener("pointercancel", handlePointerCancel);
    element.addEventListener("scroll", handleScroll, { passive: true });
    element.addEventListener("wheel", handleScroll, { passive: true });

    return () => {
      dragElement.removeEventListener("pointerdown", handlePointerDown);
      dragElement.removeEventListener("pointermove", handlePointerMove);
      dragElement.removeEventListener("pointerup", handlePointerUp);
      dragElement.removeEventListener("pointercancel", handlePointerCancel);
      element.removeEventListener("scroll", handleScroll);
      element.removeEventListener("wheel", handleScroll);
      resetDrag(false, "cleanup");
    };
  }, [itemSelector, ref, updateSelection]);

  return {
    selectionBox,
  };
};
