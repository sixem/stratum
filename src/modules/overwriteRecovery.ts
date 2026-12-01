// Work keeps interrupted local overwrite locations available across launches.
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { toMessage } from "@/lib/fsUtils";

type OverwriteNotice = {
  id: string;
  destination: string;
  conversionOutput?: string;
  previous: string | null;
  incoming: string | null;
  message: string;
};

export const useOverwriteRecovery = create<{ notices: OverwriteNotice[]; error: string }>(() => ({
  notices: [], error: "",
}));
let request = 0;

export async function refreshOverwrites() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const current = ++request;
  try {
    const notices = await invoke<OverwriteNotice[]>("local_overwrite_recovery");
    if (current === request) useOverwriteRecovery.setState({ notices, error: "" });
  } catch (error) {
    if (current === request) useOverwriteRecovery.setState({ error: toMessage(error, "Could not read local overwrite recovery.") });
  }
}

export async function acknowledgeOverwrite(id: string) {
  try {
    await invoke("acknowledge_local_overwrite", { id });
    await refreshOverwrites();
  } catch (error) {
    useOverwriteRecovery.setState({ error: toMessage(error, "Could not close this notice.") });
  }
}
