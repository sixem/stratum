// Embedded PowerShell sessions. Output is pulled with terminalRead until it
// returns an empty buffer, which means the shell exited.
import { invoke, type Channel } from "@tauri-apps/api/core";

export type OpenedTerminal = { id: number; directory: string };

export const openTerminal = <Location>(directory: string, cols: number, rows: number, location: Channel<Location>) =>
  invoke<OpenedTerminal>("terminal_open", { directory, cols, rows, location });
export const readTerminal = (id: number) => invoke<ArrayBuffer>("terminal_read", { id });
// Text input is sent as a string; raw bytes from binary input as a byte array.
export const writeTerminal = (id: number, data: string | number[]) => invoke<void>("terminal_write", { id, data });
export const resizeTerminal = (id: number, cols: number, rows: number) => invoke<void>("terminal_resize", { id, cols, rows });
export const closeTerminal = (id: number) => invoke<void>("terminal_close", { id });
// Moves the shell to a folder the pane opened. version orders requests, so a late answer is ignored.
export const linkTerminalDirectory = (id: number, version: number, path: string | null) =>
  invoke<void>("terminal_link_directory", { id, version, path });
