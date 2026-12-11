// A file or folder in an SFTP listing. Symbolic links are listed as their own
// entries; the target is resolved only when the user opens one.
import type { FileEntry } from "./fs.ts";

export type RemoteEntry = FileEntry & { isSymlink?: boolean };
