// Find the nearest thumbnail beyond the visible strip, including clipped items.
export function previewPageIndex(
  strip: HTMLElement | null,
  activeIndex: number,
  itemCount: number,
  direction: -1 | 1,
) {
  if (!itemCount || activeIndex < 0) return -1;
  const end = itemCount - 1;
  let outside: number | undefined;
  if (strip && strip.clientHeight > 0) {
    const top = strip.getBoundingClientRect().top + strip.clientTop;
    const bottom = top + strip.clientHeight;
    for (const item of strip.querySelectorAll<HTMLElement>("[data-preview-index]")) {
      const index = Number(item.dataset.previewIndex);
      if (!Number.isInteger(index) || index < 0 || index > end) continue;
      const bounds = item.getBoundingClientRect();
      if (direction < 0 && bounds.top < top) outside = Math.max(outside ?? -1, index);
      if (direction > 0 && bounds.bottom > bottom) outside = Math.min(outside ?? itemCount, index);
    }
  }
  return direction < 0
    ? Math.max(0, Math.min(activeIndex - 1, outside ?? 0))
    : Math.min(end, Math.max(activeIndex + 1, outside ?? end));
}
