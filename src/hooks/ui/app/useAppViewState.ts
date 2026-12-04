// Manages path/search inputs and view focus behavior for the main panel.
import {
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { normalizeTypedPath } from "@/lib";
import type { ListDirOptions } from "@/types";

type UseAppViewStateOptions = {
  displayPath: string;
  parentPath: string | null;
  searchValue: string;
  setSearchValue: (value: string) => void;
  jumpTo: (path: string, options?: ListDirOptions) => void;
  browseTo: (path: string, intent?: "listing") => void;
};

export const useAppViewState = ({
  displayPath,
  parentPath,
  searchValue,
  setSearchValue,
  jumpTo,
  browseTo,
}: UseAppViewStateOptions) => {
  const [pathValue, setPathValue] = useState("");
  const deferredSearchValue = useDeferredValue(searchValue);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    // Sync the path input before paint so tab switches feel immediate.
    setPathValue(displayPath);
  }, [displayPath]);

  const browseFromView = useCallback(
    (path: string, intent?: "listing") => {
      if (searchValue.trim()) {
        mainRef.current?.focus({ preventScroll: true });
      }
      browseTo(path, intent);
    },
    [browseTo, searchValue],
  );

  const handleGo = useCallback(() => {
    const trimmed = normalizeTypedPath(pathValue.trim());
    if (!trimmed) return;
    // Hand the keyboard to the file view, like the bottom pane does.
    mainRef.current?.focus({ preventScroll: true });
    jumpTo(trimmed);
  }, [jumpTo, pathValue]);

  const handleUp = useCallback(() => {
    if (!parentPath) return;
    browseTo(parentPath);
  }, [browseTo, parentPath]);

  // Clear the search field and move focus back to the main view.
  const clearSearchAndFocusView = useCallback(() => {
    setSearchValue("");
    mainRef.current?.focus({ preventScroll: true });
  }, [setSearchValue]);

  return {
    pathValue,
    setPathValue,
    deferredSearchValue,
    searchInputRef,
    mainRef,
    browseFromView,
    handleGo,
    handleUp,
    clearSearchAndFocusView,
  };
};
