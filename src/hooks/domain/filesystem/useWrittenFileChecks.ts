// Rechecks files that the watcher reported as written to, a few times while
// their size and dates settle (see FileWriteChecks). A check that changes the
// listing's order or filter asks for a full refresh instead of a row update.
import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";
import { folderPathKey } from "@/lib";
import type { FileEntry, SortState } from "@/types";
import type { MetaRequestOptions } from "./fileManager.types";
import { FileWriteChecks } from "./fileWriteChecks";

// The parts of the watched view that a write check reads when it runs.
export type WriteCheckView = {
  enabled: boolean;
  currentPath: string;
  activeTabPath: string;
  entryByPath: ReadonlyMap<string, FileEntry>;
  sortState: SortState;
  searchQuery: string;
  requestEntryMeta?: (paths: string[], options?: MetaRequestOptions) => Promise<unknown>;
};

// Whether the view still shows the folder the checks were scheduled for.
const showsFolder = (view: WriteCheckView, key: string) =>
  view.enabled && folderPathKey(view.currentPath) === key && folderPathKey(view.activeTabPath) === key;

export const useWrittenFileChecks = (
  viewRef: RefObject<WriteCheckView>,
  // Stable callback for a change the listing must re-sort or re-filter.
  onLayoutChange: () => void,
) => {
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<{ key: string; checks: FileWriteChecks } | null>(null);

  const clear = useCallback(() => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = null;
  }, []);

  // Reads fresh metadata for written files in the folder with key `key`.
  const check = useCallback((key: string, paths: string[]) => {
    let refreshRequested = false;
    void viewRef.current.requestEntryMeta?.(paths, {
      force: true,
      onFileChecked: (path, meta) => {
        const view = viewRef.current;
        if (refreshRequested || !showsFolder(view, key)) return;
        const entry = view.entryByPath.get(path);
        const sort = view.sortState.key;
        // Metadata changes can invalidate the native order or a size filter.
        // Let the listing apply its normal comparator and filter in those cases.
        const sizeSensitive = sort === "size" || /(?:^|\s)size:|[<>=]/i.test(view.searchQuery);
        if (meta?.size == null || !entry || entry.isDir ||
          (sizeSensitive && entry.size !== meta.size) ||
          (sort === "modified" && entry.modified !== meta.modified)) {
          refreshRequested = true;
          onLayoutChange();
        }
      },
    }).catch(() => {});
  }, [onLayoutChange, viewRef]);

  // Checks the files again later, while the view stays on the same folder.
  const schedule = useCallback((key: string, paths: string[]) => {
    const previous = pendingRef.current;
    const pending = previous?.key === key ? previous : { key, checks: new FileWriteChecks() };
    pending.checks.schedule(paths, performance.now());
    pendingRef.current = pending;
    if (timerRef.current != null) window.clearTimeout(timerRef.current);

    const scheduleNext = () => {
      const nextDueAt = pending.checks.nextDueAt;
      if (nextDueAt === null) {
        pendingRef.current = null;
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!showsFolder(viewRef.current, key)) {
          pendingRef.current = null;
          return;
        }
        const due = pending.checks.takeDue(performance.now());
        if (due.length > 0) check(key, due);
        scheduleNext();
      }, Math.max(0, Math.ceil(nextDueAt - performance.now())));
    };

    scheduleNext();
  }, [check, viewRef]);

  // The folder key the scheduled checks belong to, if any.
  const pendingKey = useCallback(() => pendingRef.current?.key ?? null, []);

  useEffect(() => clear, [clear]);

  return { check, schedule, clear, pendingKey };
};
