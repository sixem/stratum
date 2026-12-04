// Error log commands: its folder, and recording frontend errors in it.
import { invoke } from "@tauri-apps/api/core";

export const getLogFolder = () => invoke<string>("log_folder");

export const logFrontendError = (message: string) => invoke<void>("log_frontend_error", { message });
