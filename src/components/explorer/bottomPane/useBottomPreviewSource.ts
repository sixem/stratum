// Offers the bottom folder's entries to quick preview while its listing is
// shown. Returns the flag that says whether the current view is still the one
// a gallery selection belongs to.
import { useLayoutEffect, useMemo } from "react";
import type { RefObject } from "react";
import type { PanePreviewBindings, PreviewGallerySource } from "@/hooks/ui/view/useQuickPreview";
import type { useBottomFolder } from "./useBottomFolder";

type Options = {
  folder: ReturnType<typeof useBottomFolder>;
  preview: PanePreviewBindings;
  ready: boolean;
  root: RefObject<HTMLElement | null>;
  files: RefObject<HTMLDivElement | null>;
};

export const useBottomPreviewSource = ({ folder, preview, ready, root, files }: Options) => {
  const { dir, tabs, model, selection, viewKey } = folder;
  const path = dir.currentPath;
  // A fresh flag for each view and search, so a late selection from the previous one is ignored.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const viewVisit = useMemo(() => ({ current: false }), [viewKey, tabs.searchValue]);
  useLayoutEffect(() => {
    viewVisit.current = ready;
    return () => { viewVisit.current = false; };
  }, [ready, viewVisit]);
  const selectEntry = selection.setSelection;
  const gallery = useMemo<PreviewGallerySource>(() => ({
    origin: tabs.activeTabId ? { pane: "bottom", tabId: tabs.activeTabId,
      tabPath: tabs.activeTab?.path ?? path, folderPath: path, search: tabs.searchValue } : undefined,
    items: dir.entries,
    entryByPath: model.entryByPath,
    onSelectPath: (selectedPath) => {
      if (viewVisit.current) selectEntry([selectedPath], selectedPath);
    },
  }), [dir.entries, model.entryByPath, selectEntry, viewVisit, tabs.activeTabId, tabs.activeTab?.path, tabs.searchValue, path]);
  const registerPreviewSource = preview.registerSource;
  const { getSelectionSnapshot } = selection;
  const mapVisit = tabs.activeTab?.mapVisit;
  useLayoutEffect(() => {
    if (!ready || mapVisit || !root.current || !files.current) return;
    return registerPreviewSource({
      getGallery: () => gallery,
      paneRoot: root.current,
      filesRoot: files.current,
      isCurrent: () => viewVisit.current,
      getSelectionSnapshot,
    });
  }, [gallery, getSelectionSnapshot, ready, registerPreviewSource, viewVisit, mapVisit, root, files]);
  return viewVisit;
};
