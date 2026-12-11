// FFmpeg status, checked only when a feature needs it and then kept for the session.
// Checking runs FFmpeg, so Settings and the conversion dialog share one cached answer
// instead of each checking on every open.
import { createWithEqualityFn } from "zustand/traditional";
import { getFfmpegStatus, installFfmpeg } from "@/api/ffmpeg";
import type { FfmpegStatus } from "@/types";
import { useSettingsStore } from "./settings.store";

type FfmpegState = {
  // The answer for `checkedPath`, the FFmpeg path setting it was checked with.
  status: FfmpegStatus | null;
  checkedPath: string | null;
  checking: boolean;
  installing: boolean;
  installError: string | null;
};

export const useFfmpegStore = createWithEqualityFn<FfmpegState>(() => ({
  status: null,
  checkedPath: null,
  checking: false,
  installing: false,
  installError: null,
}));

const UNKNOWN_STATUS: FfmpegStatus = {
  available: false,
  path: null,
  message: "Couldn't check FFmpeg on this computer.",
  canInstall: false,
};

let inFlight: { path: string; promise: Promise<FfmpegStatus> } | null = null;

// Returns the cached status for the current FFmpeg setting, checking only if needed.
// `force` checks again, such as after installing FFmpeg outside Stratum.
export const ensureFfmpegStatus = (force = false): Promise<FfmpegStatus> => {
  const path = useSettingsStore.getState().ffmpegPath;
  const { status, checkedPath } = useFfmpegStore.getState();
  if (!force && status && checkedPath === path) return Promise.resolve(status);
  if (inFlight?.path === path) return inFlight.promise;

  useFfmpegStore.setState(checkedPath === path ? { checking: true } : { checking: true, status: null });
  const promise: Promise<FfmpegStatus> = getFfmpegStatus(path)
    .catch(() => UNKNOWN_STATUS)
    .then((result) => {
      // A newer check for a different path replaces this one.
      if (inFlight?.promise === promise) {
        inFlight = null;
        useFfmpegStore.setState({ status: result, checkedPath: path, checking: false });
      }
      return result;
    });
  inFlight = { path, promise };
  return promise;
};

// Installs FFmpeg with winget, then checks again. Resolves to whether FFmpeg is usable.
export const installFfmpegForUser = async (): Promise<boolean> => {
  if (useFfmpegStore.getState().installing) return false;
  useFfmpegStore.setState({ installing: true, installError: null });
  let error: string | null = null;
  try {
    await installFfmpeg();
  } catch (reason) {
    error = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : String(reason);
  }
  // winget can report a failure when FFmpeg was already installed, so the check decides.
  const status = await ensureFfmpegStatus(true);
  useFfmpegStore.setState({
    installing: false,
    installError: status.available ? null : error
      ?? "FFmpeg was installed, but Stratum couldn't find it yet. Try Check again, or restart Stratum.",
  });
  return status.available;
};
