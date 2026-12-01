import type { BatchRenamePreset } from "../batchRenamePresetStore";
import type { QuickMovePreferences } from "../quickMovePreferences";
import type { PortableSettings } from "../settings.preferences";
import type { Workspace, WorkspaceLayout, WorkspaceSession } from "../workspaceStore";
import type { RemoteProfile } from "../remoteProfiles";

export const BACKUP_FORMAT = "stratum.backup";
export const BACKUP_VERSION = 1;

export type BackupWorkspace = Workspace & {
  draft?: WorkspaceLayout;
  recentMoves: readonly string[];
  quickMove?: QuickMovePreferences;
};

export type BackupProfile = {
  settings: PortableSettings;
  settingsVersion: number;
  renamePresets: BatchRenamePreset[];
  current: WorkspaceSession;
  previous: WorkspaceSession | null;
  unnamedRecentMoves: readonly string[];
  unnamedQuickMove?: QuickMovePreferences;
  panePreferences: { showBreadcrumbs: boolean };
  previewPreferences: { volume: number; audioVolume?: number; muted?: boolean; stripOpen: boolean };
};

type BackupHeader = {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  createdAt: string;
  workspaces: BackupWorkspace[];
  // Omitted by older backups or when the user excludes SSH host details.
  remoteHosts?: RemoteProfile[];
};

export type StratumBackup = BackupHeader & (
  | { scope: "full"; profile: BackupProfile }
  | { scope: "workspaces" }
);
