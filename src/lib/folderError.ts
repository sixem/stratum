import { commandErrorKind } from "./commandErrors.ts";

const FOLDER_ERROR_TEXT: Partial<Record<ReturnType<typeof commandErrorKind>, string>> = {
  notFound: "This folder doesn't exist. It may have been moved, renamed or deleted.",
  accessDenied: "You don't have permission to open this folder.",
  notADirectory: "This path points to a file, not a folder.",
  deviceNotReady: "This drive isn't ready. Insert the disk or reconnect it.",
  networkUnavailable: "This network location is unavailable.",
};

// Turn a raw "os error N" from opening a folder into a sentence people can act on.
export const describeFolderError = (message: string) =>
  FOLDER_ERROR_TEXT[commandErrorKind(message)] ?? message;
