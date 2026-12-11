// File clipboard IPC. The sequence identifies the exact Cut that a move consumed.
import { invoke } from "@tauri-apps/api/core";

export type FileClipboardMode = "copy" | "move";

export type FileClipboard = {
  paths: string[];
  mode: FileClipboardMode;
  sequence: number;
  // Items without file paths, such as files copied from a phone in Explorer.
  virtualFiles: boolean;
};

// Virtual clipboard items read into a temporary stage. Copy them with
// `transferEntries(..., dropStage)` and release the stage afterwards.
export type StagedClipboardFiles = {
  paths: string[];
  stage: number;
};

export const setFileClipboard = (paths: string[], mode: FileClipboardMode) =>
  invoke<void>("set_clipboard_paths", { paths, mode });

export const setTextClipboard = (text: string) => invoke<void>("set_clipboard_text", { text });

export const setRemoteClipboard = (text: string, token: string, expectedSequence?: number) =>
  invoke<number>("set_remote_clipboard", { text, token, expectedSequence });

export const getFileClipboard = () => invoke<FileClipboard>("get_file_clipboard");

export const stageClipboardFiles = () =>
  invoke<StagedClipboardFiles | null>("stage_clipboard_files");

export const finishFileCut = (sequence: number, moved: string[]) =>
  invoke<void>("finish_file_cut", { sequence, moved });
