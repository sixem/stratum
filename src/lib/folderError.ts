// Turn a raw "os error N" from opening a folder into a sentence people can act on.
export const describeFolderError = (message: string) => {
  const code = Number(/os error (\d+)/i.exec(message)?.[1]);
  const lower = message.toLowerCase();
  if (code === 2 || code === 3 || lower.includes("not found") || lower.includes("cannot find")) {
    return "This folder doesn't exist anymore. It may have been moved, renamed or deleted.";
  }
  if (code === 5 || lower.includes("denied")) return "You don't have permission to open this folder.";
  if (code === 267 || lower.includes("not a directory") || lower.includes("directory name is invalid")) {
    return "This path points to a file, not a folder.";
  }
  if (code === 21 || lower.includes("device is not ready")) return "This drive isn't ready. Insert the disk or reconnect it.";
  if (code === 53 || code === 67 || code === 64 || code === 1222) return "This network location is unavailable.";
  return message;
};
