// FFmpeg checks and installation backed by the Tauri backend.
import { invoke } from "@tauri-apps/api/core";
import type { FfmpegStatus } from "@/types";

// Runs FFmpeg to verify it. Call through `ensureFfmpegStatus`, which caches the answer.
export const getFfmpegStatus = (ffmpegPath: string) =>
  invoke<FfmpegStatus>("get_ffmpeg_status", { ffmpegPath });

// Installs FFmpeg for the current user with winget. Can take a few minutes.
export const installFfmpeg = () => invoke<void>("install_ffmpeg");
