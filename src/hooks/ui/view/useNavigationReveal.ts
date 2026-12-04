// Select and position the entry a navigation is meant to reveal.
import { useLayoutEffect, useRef } from "react";
import type { ScrollAlignment } from "@/hooks/perf/scroll";
import type { NavigationReveal } from "@/types/tabs";
import { folderPathKey } from "@/lib/paths";
import type { FileViewModel } from "./useFileViewModel";

type NavigationRevealOptions = {
  path: NavigationReveal | null;
  viewKey: string;
  loading: boolean;
  viewModel: FileViewModel;
  setSelection: (paths: string[], anchor?: string) => void;
  scrollToIndex: (index: number, alignment?: ScrollAlignment) => void;
};

export const useNavigationReveal = ({
  path, viewKey, loading, viewModel, setSelection, scrollToIndex,
}: NavigationRevealOptions) => {
  const revealed = useRef<{ path: NavigationReveal; viewKey: string } | null>(null);
  useLayoutEffect(() => {
    if (!path) {
      revealed.current = null;
      return;
    }
    if (loading || (revealed.current?.path === path && revealed.current.viewKey === viewKey)) return;

    const paths = typeof path === "string" ? [path] : path;
    let normalizedEntries: Map<string, string> | undefined;
    const matches = [...new Set(paths.flatMap((item) => {
      let entry = viewModel.entryByPath.get(item);
      if (!entry) {
        if (!normalizedEntries) {
          normalizedEntries = new Map();
          for (const candidate of viewModel.entryByPath.values()) {
            const key = folderPathKey(candidate.path);
            if (!normalizedEntries.has(key)) normalizedEntries.set(key, candidate.path);
          }
        }
        const match = normalizedEntries.get(folderPathKey(item));
        if (match) entry = viewModel.entryByPath.get(match);
      }
      return entry && (typeof path === "string" || !entry.isDir) && viewModel.indexMap.has(entry.path) ? [entry.path] : [];
    }))];
    if (!matches.length && typeof path === "string") return;
    revealed.current = { path, viewKey };
    if (!matches.length) return;
    setSelection(matches, matches[0]);
    scrollToIndex(viewModel.indexMap.get(matches[0])!, "center");
  }, [loading, path, scrollToIndex, setSelection, viewKey, viewModel]);
};
