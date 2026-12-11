// DOM reads for the selection rectangle: where a press may start a drag, the
// grid's measurements, and the rows currently rendered. The geometry itself
// lives in selectionDragMath.ts so it can be tested without a DOM.
import { isEditableElement } from "@/lib";
import type { CachedSelectionItem } from "./selectionDragMath";

const parsePixels = (value: string | null) => {
  if (!value) return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

// Native scrollbar interactions should scroll only, not start selection drag.
const isPointerOnNativeScrollbar = (element: HTMLElement, event: PointerEvent) => {
  const bounds = element.getBoundingClientRect();
  const contentLeft = bounds.left + element.clientLeft;
  const contentTop = bounds.top + element.clientTop;
  const contentRight = contentLeft + element.clientWidth;
  const contentBottom = contentTop + element.clientHeight;
  const onVerticalScrollbar =
    element.scrollHeight > element.clientHeight &&
    event.clientX >= contentRight &&
    event.clientX <= bounds.right;
  const onHorizontalScrollbar =
    element.scrollWidth > element.clientWidth &&
    event.clientY >= contentBottom &&
    event.clientY <= bounds.bottom;
  return onVerticalScrollbar || onHorizontalScrollbar;
};

// Why a press should not start a selection drag, or null when it may.
export const selectionDragBlocker = (
  element: HTMLElement,
  target: HTMLElement,
  event: PointerEvent,
  itemSelector: string,
): string | null => {
  if (isPointerOnNativeScrollbar(element, event)) return "native-scrollbar";
  if (target.closest(itemSelector)) return "on-item";
  if (target.closest("[data-selection-ignore=\"true\"]")) return "selection-ignore";
  if (isEditableElement(target) || target.closest("button, a, [role=\"button\"]")) return "interactive";
  return null;
};

// The grid measurements a layout snapshot needs to place its cells.
export const measureGrid = (element: HTMLElement) => {
  const styles = window.getComputedStyle(element);
  return {
    clientWidth: element.clientWidth,
    paddingLeft: parsePixels(styles.paddingLeft),
    paddingRight: parsePixels(styles.paddingRight),
    paddingTop: parsePixels(styles.paddingTop),
    centerGrid: document.documentElement?.dataset.gridCenter !== "false",
  };
};

// The rendered rows and their positions, for views without a layout snapshot.
export const collectItemRects = (element: HTMLElement, itemSelector: string) => {
  const items: CachedSelectionItem[] = [];
  element.querySelectorAll<HTMLElement>(itemSelector).forEach((node) => {
    const path = node.dataset.remotePath ?? node.dataset.path;
    if (!path) return;
    items.push({ path, rect: node.getBoundingClientRect() });
  });
  return items;
};
