// Work keeps interrupted local overwrite locations available across launches.
import { acknowledgeLocalOverwrite, listLocalOverwriteRecovery, type OverwriteNotice } from "@/api/fs";
import { create } from "zustand";
import { toMessage } from "@/lib/fsUtils";


export const useOverwriteRecovery = create<{ notices: OverwriteNotice[]; error: string }>(() => ({
  notices: [], error: "",
}));
let request = 0;

export async function refreshOverwrites() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const current = ++request;
  try {
    const notices = await listLocalOverwriteRecovery();
    if (current === request) useOverwriteRecovery.setState({ notices, error: "" });
  } catch (error) {
    if (current === request) useOverwriteRecovery.setState({ error: toMessage(error, "Couldn't read local overwrite recovery.") });
  }
}

export async function acknowledgeOverwrite(id: string) {
  try {
    await acknowledgeLocalOverwrite(id);
    await refreshOverwrites();
  } catch (error) {
    useOverwriteRecovery.setState({ error: toMessage(error, "Couldn't close this notice.") });
  }
}
