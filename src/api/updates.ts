// App updates. Checking is safe at any time; applying restarts the app, so it
// only follows a user action.
import { invoke } from "@tauri-apps/api/core";

export type UpdateRelease = {
  version: string;
  publishedAt: string;
  notes: string;
  action: "install" | "portable" | "msi";
};

export const checkAppUpdate = () => invoke<UpdateRelease | null>("check_app_update");
// confirmedTerminals: the user agreed to close running PowerShell sessions.
export const applyAppUpdate = (release: Pick<UpdateRelease, "version" | "publishedAt">, confirmedTerminals: boolean) =>
  invoke<void>("apply_app_update", { version: release.version, publishedAt: release.publishedAt, confirmedTerminals });
