// One place that turns a rejected backend command into a kind of failure.
// Commands reject with plain strings, so callers branch on the kind here
// instead of matching message text themselves.

// Must equal TRANSFER_CANCELLED_MESSAGE in src-tauri/src/domain/filesystem/transfer/mod.rs.
const CANCELLED_MESSAGE = "Transfer cancelled";

export type CommandErrorKind =
  | "cancelled"
  | "notFound"
  | "accessDenied"
  | "notADirectory"
  | "deviceNotReady"
  | "networkUnavailable"
  | "other";

const rawMessage = (error: unknown) => {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "";
};

// The rejection's text, or the fallback when it has none.
export const commandErrorMessage = (error: unknown, fallback: string) => {
  const message = rawMessage(error);
  return message.trim() ? message : fallback;
};

export const commandErrorKind = (error: unknown): CommandErrorKind => {
  const message = rawMessage(error).trim();
  if (message === CANCELLED_MESSAGE) return "cancelled";
  const code = Number(/os error (\d+)/i.exec(message)?.[1]);
  const lower = message.toLowerCase();
  if (code === 2 || code === 3 || lower.includes("not found") || lower.includes("cannot find")) return "notFound";
  if (code === 5 || lower.includes("denied")) return "accessDenied";
  if (code === 267 || lower.includes("not a directory") || lower.includes("directory name is invalid")) {
    return "notADirectory";
  }
  if (code === 21 || lower.includes("device is not ready")) return "deviceNotReady";
  if (code === 53 || code === 67 || code === 64 || code === 1222) return "networkUnavailable";
  return "other";
};
