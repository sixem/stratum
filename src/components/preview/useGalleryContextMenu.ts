// Actions always use the thumbnail that opened the menu.
import { useCallback, useEffect, useMemo, useState } from "react";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { openPathProperties } from "@/api";
import { applyContextMenuVisibility } from "@/lib/contextMenuVisibility";
import { remoteParent } from "@/lib/remotePaths";
import type { GalleryOrigin } from "@/lib/galleryReveal";
import { toMessage } from "@/lib/fsUtils";
import { useIndexedSearchUiStore, usePromptStore, useSettingsStore } from "@/modules";
import { writeFileClipboard, writeRemoteClipboard, writeTextClipboard } from "@/modules/clipboardStore";
import { revealGalleryItem } from "@/modules/galleryReveal";
import { useRemoteHosts } from "@/modules/remoteHosts";
import { showLocalCopies } from "@/components/remote/LocalCopies";
import { openRemoteFile } from "@/components/remote/remoteOpen";
import { showRemoteProperties } from "@/components/remote/RemoteProperties";
import type { ContextMenuItem, FileEntry } from "@/types";

type MenuRequest = { entry: FileEntry; x: number; y: number; focusFirstItem?: boolean };
type Options = {
  items: FileEntry[];
  remote?: { profileId: string; sessionId: number };
  origin?: GalleryOrigin;
  closePreview: () => void;
};

const reportError = (title: string, error: unknown) => usePromptStore.getState().showPrompt({
  title, content: toMessage(error, "The action could not be completed."),
  confirmLabel: "OK", cancelLabel: null, aboveOverlays: true, queued: true,
});

export function useGalleryContextMenu({ items, remote, origin, closePreview }: Options) {
  const [request, setRequest] = useState<MenuRequest | null>(null);
  const hidden = useSettingsStore(state => state.hiddenContextMenuActions);
  const close = useCallback(() => setRequest(null), []);
  const openAt = useCallback((entry: FileEntry, point: Omit<MenuRequest, "entry">) => {
    setRequest({ entry, ...point });
  }, []);
  useEffect(() => {
    if (request && !items.some(entry => entry.path === request.entry.path)) close();
  }, [close, items, request]);

  const menuItems = useMemo<ContextMenuItem[]>(() => {
    const entry = request?.entry;
    if (!entry) return [];
    const host = remote && useRemoteHosts.getState().profiles.find(profile => profile.id === remote.profileId);
    const copy = () => {
      if (!remote) { void writeFileClipboard([entry.path], "copy", true); return; }
      if (!host) { reportError("Couldn't copy item", "The remote host is unavailable."); return; }
      void writeRemoteClipboard({ profileId: remote.profileId, host: host.destination,
        path: remoteParent(entry.path), entries: [entry], mode: "copy" }, undefined, true);
    };
    const reveal = () => {
      if (useIndexedSearchUiStore.getState().open) useIndexedSearchUiStore.getState().closeModal();
      closePreview();
      revealGalleryItem(entry.path, remote?.profileId, origin);
    };
    const open = () => {
      if (remote) openRemoteFile(remote.profileId, remote.sessionId, entry.path);
      else void openPath(entry.path).catch(error => reportError("Couldn't open item", error));
    };
    const properties = () => {
      if (remote) showRemoteProperties({ ...remote, path: entry.path }, true);
      else void openPathProperties([entry.path]).catch(error => reportError("Couldn't open properties", error));
    };
    return applyContextMenuVisibility([
      { id: "gallery-reveal", label: "Reveal in Stratum", icon: "open-folder", onSelect: reveal },
      ...(!remote ? [{ id: "gallery-reveal-explorer", label: "Show in File Explorer", icon: "open-external" as const,
        onSelect: () => { void revealItemInDir(entry.path).catch(error => reportError("Couldn't show item", error)); } }] : []),
      { id: "entry-open", label: "Open in default app", icon: "open", onSelect: open },
      ...(remote ? [{ id: "gallery-local-copies", label: "Show local copies…", icon: "open-folder" as const,
        onSelect: () => {
          if (host) showLocalCopies({ profileId: remote.profileId, host: host.destination, path: entry.path });
          else reportError("Couldn't show local copies", "The remote host is unavailable.");
        } }] : []),
      { kind: "divider", id: "gallery-divider-copy" },
      { id: "entry-copy", label: "Copy", icon: "copy", onSelect: copy },
      { kind: "submenu", id: "entry-copy-as-text", label: "Copy as text", icon: "copy-text", items: [
        { id: "entry-copy-full-paths", label: "Full path", icon: "copy", onSelect: () => { void writeTextClipboard(entry.path, true); } },
        { id: "entry-copy-file-names", label: "File name", icon: "copy", onSelect: () => { void writeTextClipboard(entry.name, true); } },
      ] },
      { kind: "divider", id: "gallery-divider-properties" },
      { id: "entry-properties", label: "Properties", icon: "properties", onSelect: properties },
    ], hidden);
  }, [closePreview, hidden, origin, remote, request]);

  return { openAt, close, open: Boolean(request), items: menuItems, x: request?.x ?? 0,
    y: request?.y ?? 0, focusFirstItem: request?.focusFirstItem };
}
