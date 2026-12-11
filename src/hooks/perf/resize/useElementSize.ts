import { useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

type ElementSize = {
  width: number;
  height: number;
};

export const useElementSize = (ref: RefObject<HTMLElement | null>) => {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });
  const sizeRef = useRef(size);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      const current = sizeRef.current;
      if (current.width === width && current.height === height) return;
      const next = { width, height };
      sizeRef.current = next;
      setSize(next);
    };

    // Run one initial measurement when we attach to the element.
    measure();
    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(element);

    return () => observer.disconnect();
  }, [ref]);

  return size;
};
