// Centralizes grid-level event decoding and empty-state actions.
// This keeps FileGrid focused on declaring the view while the controller
// translates DOM dataset values back into typed app callbacks.
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ComponentProps,
} from "react";
import { useCallback, useMemo } from "react";
import { useCreateEntryPrompt } from "@/hooks";
import { getEmptyMessage, handleMiddleClick, normalizePath } from "@/lib";
import { EmptyState } from "@/components/primitives/EmptyState";
import type {
  FileGridContextMenuProps,
  FileGridCreationProps,
  FileGridEntryContextTarget,
  FileGridNavigationProps,
  FileGridSelectionProps,
  FileGridViewProps,
} from "./fileGrid.types";

type EmptyActions = ComponentProps<typeof EmptyState>["actions"];

type UseFileGridControllerOptions = {
  view: FileGridViewProps;
  selection: FileGridSelectionProps;
  navigation: FileGridNavigationProps;
  contextMenu: FileGridContextMenuProps;
  creation?: FileGridCreationProps;
};

type GridCardDataset = {
  path: string | null;
  name: string;
  isDir: boolean;
  index: number | null;
};

const readGridCardDataset = (element: HTMLElement): GridCardDataset => {
  const path = element.dataset.remotePath ?? element.dataset.path ?? null;
  const rawIndex = element.dataset.index;
  const index = rawIndex == null ? null : Number(rawIndex);

  return {
    path,
    name: element.dataset.name ?? "",
    isDir: element.dataset.isDir === "true",
    index: Number.isNaN(index) ? null : index,
  };
};

const toContextTarget = (dataset: GridCardDataset): FileGridEntryContextTarget | null => {
  if (!dataset.path) return null;
  return {
    path: dataset.path,
    name: dataset.name,
    isDir: dataset.isDir,
  };
};

export const useFileGridController = ({
  view,
  selection,
  navigation,
  contextMenu,
  creation,
}: UseFileGridControllerOptions) => {
  const isDeletePending = useCallback(
    (path: string) => {
      if (selection.pendingDeletePaths.size === 0) return false;
      const key = normalizePath(path) ?? path.trim();
      return key ? selection.pendingDeletePaths.has(key) : false;
    },
    [selection.pendingDeletePaths],
  );
  const isTransferPending = useCallback(
    (path: string) => {
      if (selection.pendingTransferPaths.size === 0) return false;
      const key = normalizePath(path) ?? path.trim();
      return key ? selection.pendingTransferPaths.has(key) : false;
    },
    [selection.pendingTransferPaths],
  );

  const emptyMessage = getEmptyMessage(view.searchQuery, view.unsupportedNameCount);
  const resolvedIndexMap = useMemo(() => {
    if (view.indexMap) return view.indexMap;
    const map = new Map<string, number>();
    view.items.forEach((item, index) => {
      const key = item.type === "parent" ? item.path : item.entry.path;
      map.set(key, index);
    });
    return map;
  }, [view.indexMap, view.items]);

  const handleCardSelect = useCallback(
    (event: ReactMouseEvent) => {
      const dataset = readGridCardDataset(event.currentTarget as HTMLElement);
      if (!dataset.path || dataset.index == null) return;
      selection.onSelectItem(dataset.path, dataset.index, event);
    },
    [selection],
  );

  const handleCardOpen = useCallback(
    (event: ReactMouseEvent) => {
      const dataset = readGridCardDataset(event.currentTarget as HTMLElement);
      if (!dataset.path) return;
      if (dataset.isDir) {
        navigation.onOpenDir(dataset.path);
        return;
      }
      navigation.onOpenEntry(dataset.path);
    },
    [navigation],
  );

  const handleCardOpenNewTab = useCallback(
    (event: ReactMouseEvent) => {
      if (!navigation.onOpenDirNewTab) return;
      const dataset = readGridCardDataset(event.currentTarget as HTMLElement);
      if (!dataset.path || (!dataset.isDir && !navigation.canBrowseEntry?.(dataset.path))) return;
      handleMiddleClick(event, () => navigation.onOpenDirNewTab?.(dataset.path!));
    },
    [navigation],
  );

  const handleEntryContextMenuDown = useCallback(
    (event: ReactPointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!contextMenu.onEntryContextMenuDown) return;
      const target = toContextTarget(readGridCardDataset(event.currentTarget as HTMLElement));
      if (!target) return;
      contextMenu.onEntryContextMenuDown(event, target);
    },
    [contextMenu],
  );

  const handleEntryContextMenu = useCallback(
    (event: ReactPointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!contextMenu.onEntryContextMenu) return;
      const target = toContextTarget(readGridCardDataset(event.currentTarget as HTMLElement));
      if (!target) return;
      contextMenu.onEntryContextMenu(event, target);
    },
    [contextMenu],
  );

  const handleParentContextMenu = useCallback((event: ReactPointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleParentSelect = useCallback(
    (event: ReactMouseEvent) => {
      if (event.button !== 0) return;
      selection.onClearSelection();
    },
    [selection],
  );

  const showCreatePrompt = useCreateEntryPrompt();
  const emptyActions: EmptyActions = useMemo(() => {
    if (view.searchQuery.trim()) {
      return view.onClearSearch ? [{ label: "Clear filter", onClick: view.onClearSearch }] : undefined;
    }

    const actions: NonNullable<EmptyActions> = [];
    if (view.canGoUp && view.onGoUp) {
      actions.push({
        label: "Go up",
        onClick: view.onGoUp,
      });
    }
    if (!creation) return actions;
    actions.push({
      label: "New folder",
      onClick: () =>
        showCreatePrompt({
          kind: "folder",
          parentPath: view.currentPath,
          preserveWhitespace: creation.preserveWhitespace,
          onCreate: creation.onCreateFolder,
          onCreateAndGo: creation.onCreateFolderAndGo,
        }),
    });
    actions.push({
      label: "New file",
      onClick: () =>
        showCreatePrompt({
          kind: "file",
          parentPath: view.currentPath,
          preserveWhitespace: creation.preserveWhitespace,
          onCreate: creation.onCreateFile,
        }),
    });
    return actions;
  }, [creation, showCreatePrompt, view.canGoUp, view.currentPath, view.onGoUp, view.onClearSearch, view.searchQuery]);

  return {
    isDeletePending,
    isTransferPending,
    emptyMessage,
    emptyActions,
    resolvedIndexMap,
    handleCardSelect,
    handleCardOpen,
    handleCardOpenNewTab,
    handleEntryContextMenuDown,
    handleEntryContextMenu,
    handleParentContextMenu,
    handleParentSelect,
  };
};
