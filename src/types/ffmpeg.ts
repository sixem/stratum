// FFmpeg availability as reported by the backend's on-demand check.
export type FfmpegStatus = {
  available: boolean;
  path: string | null;
  // Why FFmpeg is unavailable, or a note about a configured path that was skipped.
  message: string | null;
  // Whether "Install for me" can run winget on this computer.
  canInstall: boolean;
};
