// Keeps inline rename input and commit behavior aligned when extensions are hidden.
import { splitNameExtension } from "./fileName";

export const getRenameInputValue = (
  target: { name: string; isDir: boolean },
  hideExtension: boolean,
) => {
  if (!hideExtension || target.isDir) return target.name;
  return splitNameExtension(target.name).base;
};

export const resolveRenameInput = (
  value: string,
  target: { name: string; initialValue: string },
) => {
  if (value === target.initialValue) return null;
  const edited = value.trim();
  if (!edited || edited === target.initialValue) return null;
  // The suffix omitted when editing began may already be part of the new input.
  const suffix = target.name.slice(target.initialValue.length);
  const name = suffix && !edited.toLowerCase().endsWith(suffix.toLowerCase())
    ? edited + suffix : edited;
  return name === target.name ? null : name;
};
