// SFTP remote folders: connections, listings, links, file operations, previews,
// transfers and interrupted-operation recovery. Every call names the saved
// profile and the session it was made for; a call for an older session fails
// instead of acting on a reconnected host.
import { invoke } from "@tauri-apps/api/core";
import type { TransferOutcomeCounts, TransferTerminalStatus } from "@/types/fs";
import type { RemoteEntry } from "@/types/remote";

export type RemoteSessionRef = { profileId: string; sessionId: number };
export type RemoteConnection = { path: string; sessionId: number };
export type RemoteListing = { path: string; sessionId: number; entries: RemoteEntry[]; omittedEntries: number };
export type RemoteLinkTarget = { kind: "file" | "directory"; path: string };
export type RemoteProperties = {
  size: string | null; modified: number | null; permissions: number | null;
  isSymlink: boolean; linkTarget: string | null;
};
// A file opened from a remote host, kept as a local copy so edits can be found later.
export type RemoteLocalCopy = {
  id: string;
  filename: string;
  localPath: string;
  modifiedMs: number | null;
  source: { profileId: string; host: string; path: string } | null;
};
export type RemoteDeleteReport = { deleted: number; cancelled: boolean; failures: string[] };
// Both SFTP transfer commands return the native queue's per-root outcomes.
export type RemoteTransferReport = {
  status: TransferTerminalStatus;
  counts: TransferOutcomeCounts;
  items: {
    index: number;
    outcome: "copied" | "moved" | "failed" | "skipped" | "cancelled" | "notStarted";
    result: { path: string; backup: string | null; warning: string | null } | null;
    error: string | null;
  }[];
  error: string | null;
};
export type RemoteConflictDecision = "replace" | "skip" | "cancel";
// One root of a batch transfer between this PC and a host, or between two hosts.
export type RemoteTransferRequest =
  | { kind: "upload"; localPath: string; remoteFolder: string }
  | { kind: "download"; remotePath: string; localFolder: string }
  | { kind: "remote"; remotePath: string; destProfile: string; destSession: number; remoteFolder: string };
// What the user saw when they started the transfer. A source that changed since is skipped.
export type RemoteExpectedEntry = { name: string; isDir: boolean; isSymlink?: boolean; size: number | null; modified: number | null };
export type RemoteTransferBatch = {
  items: { request: RemoteTransferRequest; expected?: RemoteExpectedEntry }[];
  transferId: string;
  moving: boolean;
  dropStage?: number;
};
// A same-host move, queued so Work can pause or cancel between items.
export type RemoteRenameRequest = { kind: "rename"; parent: string; destination: string; entries: readonly RemoteEntry[] };
export type RemoteRecoveryAction = "retry" | "acknowledge";
export type RemoteRecoveryDetail = {
  id: string; kind: "move" | "delete" | "destination" | "upload"; host: string;
  original: string | null; sourceHost: string | null; location: string; state: string;
  partialDeletionRisk: boolean; atOriginal: boolean; actions: RemoteRecoveryAction[];
};
export type RemoteVideoThumbnailRequest = { token: string | null; cached: string | null };

// Connections
export const openRemoteConnection = (profileId: string, host: string, startPath: string) =>
  invoke<RemoteConnection>("remote_connect", { profileId, host, startPath });
export const closeRemoteConnection = (profileId: string) => invoke<void>("remote_disconnect", { profileId });

// Listings. A listing started with an ID can be cancelled while the host answers.
export const beginRemoteListing = (remote: RemoteSessionRef) => invoke<string>("remote_begin_listing", remote);
export const listRemoteFolder = (remote: RemoteSessionRef, path: string, listingId?: string) =>
  invoke<RemoteListing>("remote_list", { ...remote, path, listingId });
export const cancelRemoteListing = (remote: RemoteSessionRef, listingId: string) =>
  invoke<void>("remote_cancel_listing", { ...remote, listingId });

// Symbolic links. resolve follows a chain to its final target; link reads one link.
export const resolveRemoteTarget = (remote: RemoteSessionRef, path: string) =>
  invoke<RemoteLinkTarget>("remote_resolve_target", { ...remote, path });
export const readRemoteLinkTarget = (remote: RemoteSessionRef, path: string) =>
  invoke<RemoteLinkTarget>("remote_link_target", { ...remote, path });
export const readRemoteProperties = (remote: RemoteSessionRef, path: string) =>
  invoke<RemoteProperties>("remote_properties", { ...remote, path });

// File operations
export const createRemoteEntry = (remote: RemoteSessionRef, parent: string, name: string, directory: boolean) =>
  invoke<void>("remote_create_entry", { ...remote, parent, name, directory });
export const renameRemoteEntry = (remote: RemoteSessionRef, parent: string, entry: RemoteEntry, name: string, operationId?: string) =>
  invoke<void>("remote_rename_entry", { ...remote, parent, entry, name, operationId });
export const deleteRemoteEntries = (remote: RemoteSessionRef, parent: string, entries: readonly RemoteEntry[], transferId: string) =>
  invoke<RemoteDeleteReport>("remote_delete_entries", { ...remote, parent, entries, transferId });

// Opening files through local copies
export const startRemoteOpen = (id: string, remote: RemoteSessionRef, path: string) =>
  invoke<void>("remote_start_open", { id, ...remote, path });
export const cancelRemoteOpen = (id: string) => invoke<void>("remote_cancel_open", { id });
export const listRemoteLocalCopies = () => invoke<RemoteLocalCopy[]>("remote_local_copies");

// Thumbnails and previews. Uploaded frames are JPEG data URLs drawn by the WebView.
export const beginRemoteThumbnail = (remote: RemoteSessionRef) => invoke<string>("remote_begin_thumbnail", remote);
export const readRemoteThumbnail = (remote: RemoteSessionRef, path: string, cacheMb: number, requestId?: string) =>
  invoke<string | null>("remote_thumbnail", { ...remote, path, cacheMb, requestId });
export const cancelRemoteThumbnail = (remote: RemoteSessionRef, requestId: string) =>
  invoke<void>("remote_cancel_thumbnail", { ...remote, requestId });
export const createRemotePreviewGrant = (remote: RemoteSessionRef, path: string) =>
  invoke<string>("create_remote_preview_grant", { ...remote, path });
export const storeRemoteGalleryThumbnail = (token: string, image: string, cacheMb: number) =>
  invoke<boolean>("store_remote_gallery_thumbnail", { token, image, cacheMb });
export const prepareRemoteVideoThumbnail = (remote: RemoteSessionRef, path: string) =>
  invoke<RemoteVideoThumbnailRequest>("prepare_remote_video_thumbnail", { ...remote, path });
export const storeRemoteVideoThumbnail = (token: string, image: string, cacheMb: number) =>
  invoke<string | null>("store_remote_video_thumbnail", { token, image, cacheMb });

// Transfers
export const transferRemoteFile = (remote: RemoteSessionRef, transferId: string, request: RemoteRenameRequest) =>
  invoke<RemoteTransferReport>("remote_transfer_file", { ...remote, transferId, request });
export const transferRemoteBatch = (remote: RemoteSessionRef, transfer: RemoteTransferBatch) =>
  invoke<RemoteTransferReport>("remote_transfer_batch", { ...remote, ...transfer });
export const decideRemoteTransferConflict = (transferId: string, decision: RemoteConflictDecision) =>
  invoke<void>("remote_transfer_conflict_decision", { transferId, decision });
export const endRemoteTransferPreflight = (transferId: string, cancelled: boolean) =>
  invoke<void>("remote_transfer_preflight_ended", { transferId, cancelled });

// Recovery of interrupted moves, deletes and uploads
export const listRemoteRecovery = () => invoke<RemoteRecoveryDetail[]>("remote_recovery_details");
export const acknowledgeRemoteRecovery = ({ id, kind, host, state }: RemoteRecoveryDetail) =>
  invoke<void>("remote_recovery_acknowledge", { id, kind, host, state });
export const finishInterruptedRemoteTransfers = (remote: RemoteSessionRef) =>
  invoke<{ restored: string[]; warnings: string[] }>("remote_finish_interrupted_transfers", remote);
