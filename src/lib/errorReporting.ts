// Send frontend errors to the backend log, since release builds have no developer console.
import { logFrontendError } from "@/api/diagnostics";

// Each distinct message is logged a few times at most, so a repeating error can't fill the log.
const MAX_REPEATS = 3;
const reported = new Map<string, number>();

export const describeError = (error: unknown) => {
  if (error instanceof Error) return error.stack || `${error.name}: ${error.message}`;
  return String(error);
};

export const reportFrontendError = (source: string, error: unknown) => {
  const message = `${source}: ${describeError(error)}`;
  console.error(message);
  if (!("__TAURI_INTERNALS__" in window)) return;
  const count = reported.get(message) ?? 0;
  if (count >= MAX_REPEATS) return;
  reported.set(message, count + 1);
  void logFrontendError(message).catch(() => {});
};

// Errors and rejected promises that nothing else handled.
export const installGlobalErrorReporting = () => {
  window.addEventListener("error", (event) => {
    reportFrontendError("Uncaught error", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportFrontendError("Unhandled rejection", event.reason);
  });
};
