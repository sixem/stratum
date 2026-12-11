// Paste uses the same managed transfers as dragging files between panes.
import { finishFileCut } from "@/api/clipboard";
import { activeCuts, readRemoteClipboard, refreshFileClipboard, useClipboardStore, withStagedClipboardFiles, writeRemoteClipboard, type RemoteClipboard } from "./clipboardStore";
import { connectRemote, useRemoteHosts } from "./remoteHosts";
import { dispatchTransfer } from "./remoteTransfer";
import type { RemoteFolder } from "@/lib/transferCommand";

async function pasteRemoteSelection(clipboard: RemoteClipboard, destination: string | RemoteFolder) {
  const { entries, profileId, host, path, sequence } = clipboard;
  const moving = clipboard.mode === "move";
  if (moving && activeCuts.has(sequence)) return;
  if (moving) activeCuts.add(sequence);
  try {
    const profile = useRemoteHosts.getState().profiles.find(item => item.id === profileId);
    if (!profile || profile.destination !== host) throw new Error("The source host changed. Select the items again.");
    await connectRemote(profile);
    const sessionId = useRemoteHosts.getState().connections[profileId]?.sessionId;
    if (!sessionId) throw new Error("The source host is disconnected.");
    const moved = await dispatchTransfer({ kind: "remote", entries, folder: { profileId, sessionId, path } }, destination, moving ? "move" : "copy");
    if (moved.length && useClipboardStore.getState().remote === clipboard) {
      const consumed = new Set(moved);
      const remaining = { ...clipboard, entries: entries.filter(entry => !consumed.has(entry.path)) };
      // Even if Windows refuses a clipboard write, consumed paths cannot move twice.
      useClipboardStore.setState({ remote: remaining.entries.length ? remaining : null });
      await writeRemoteClipboard(remaining, sequence);
    }
  } finally {
    if (moving) activeCuts.delete(sequence);
  }
}

export async function pasteRemoteClipboardToLocal(destination: string, selected?: RemoteClipboard) {
  const clipboard = selected ?? await readRemoteClipboard();
  if (!clipboard) return false;
  await pasteRemoteSelection(clipboard, destination);
  return true;
}

export async function pasteIntoRemote(destination: RemoteFolder) {
  const remote = await readRemoteClipboard();
  if (remote) return pasteRemoteSelection(remote, destination);
  const local = await refreshFileClipboard();
  if (!local.paths.length) {
    // Files without paths, such as those copied from a phone, upload from a temporary stage.
    if (local.virtualFiles) {
      await withStagedClipboardFiles((paths, stage) =>
        dispatchTransfer({ kind: "local", paths }, destination, "copy", { dropStage: stage }));
    }
    return;
  }
  const source = { kind: "local" as const, paths: local.paths };
  if (local.mode !== "move") { await dispatchTransfer(source, destination, "copy"); return; }
  if (activeCuts.has(local.sequence)) return;
  activeCuts.add(local.sequence);
  try {
    const moved = await dispatchTransfer(source, destination, "move");
    if (moved.length) {
      await finishFileCut(local.sequence, moved);
      await refreshFileClipboard();
    }
  } finally {
    activeCuts.delete(local.sequence);
  }
}
