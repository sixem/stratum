// Filesystem paths retain whitespace. Normalize only separators and casing where needed.
export const tabLabel = (path: string) => {
  if (!path) return "New tab";
  const normalized = path.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(normalized)) {
    return normalized.toUpperCase();
  }
  const parts = normalized.split(/[/\\]/);
  return parts[parts.length - 1] || normalized;
};

// Returns the last segment of a path for display.
export const getPathName = (path: string) => {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] ?? "";
};

export const normalizePath = (path: string) => {
  const normalized = path.replace(/\//g, "\\");
  return normalized.replace(/[\\]+$/, "").toLowerCase();
};

// Spelling key for listings and saved local folders. Filesystem operations
// compare native identities when two spellings may refer to the same directory.
export const folderPathKey = (path: string) => {
  const normalized = path.replace(/\//g, "\\")
    .replace(/^(?:\\\\\?\\)?[a-z]:/i, (drive) => drive.toUpperCase());
  const key = normalized.replace(/\\+$/, "");
  // A drive-relative path ("C:") and the drive's root ("C:\\") can list different folders.
  if (/^(?:\\\\\?\\)?[a-z]:$/i.test(key) && normalized.length > key.length) return key + "\\";
  return key || (normalized ? "\\" : "");
};

// Returns the parent directory for a path, or null when it cannot be resolved.
export const getParentPath = (path: string) => {
  const normalized = path.replace(/\//g, "\\");
  const trimmed = normalized.replace(/[\\]+$/, "");
  if (!trimmed) return null;
  const lastSlash = trimmed.lastIndexOf("\\");
  // Windows resolves "C:" against the drive's working directory. Undo needs "C:\".
  const drive = /^(?:\\\\\?\\)?[a-z]:/i.exec(trimmed)?.[0];
  const volume = drive?.toUpperCase() ?? /^\\\\\?\\Volume\{[0-9a-f-]+\}/i.exec(trimmed)?.[0];
  if (volume) {
    if (normalized[volume.length] !== "\\") return null;
    if (lastSlash <= volume.length) return volume + "\\";
  }
  // A UNC share is itself a filesystem root, including in extended-length paths.
  if (/^(?:\\\\\?\\UNC\\|\\\\(?![?.]\\))[^\\]+\\[^\\]+$/i.test(trimmed)) {
    return trimmed;
  }
  return lastSlash > 0 ? trimmed.slice(0, lastSlash) : null;
};

export const activeDrive = (path: string, drives: string[]) => {
  const current = normalizePath(path);
  return (
    drives.find((drive) => current.startsWith(normalizePath(drive))) ?? null
  );
};

// Typed Windows paths ("c:/users/me", "//server/share") keep the native
// spelling everywhere else in the app, so convert them before navigating.
// A drive-relative "C:Windows" is read from the drive root, like "C:\Windows".
export const normalizeTypedPath = (path: string) => {
  if (!/^[a-zA-Z]:|^[\\/]{2}[^\\/]/.test(path)) return path;
  const native = path.replace(/\//g, "\\").replace(/^([a-zA-Z]:)(?=[^\\])/, "$1\\")
    .replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  // Collapse doubled separators after the UNC prefix and drop a trailing one, but keep "C:\".
  const tidy = native.replace(/(?<=.)\\{2,}/g, "\\");
  return /^[A-Z]:\\$/.test(tidy) ? tidy : tidy.replace(/(?<=[^\\:])\\+$/, "");
};
