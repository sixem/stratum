// The inline rename field's validation message. Only one inline rename is edited at a time.
import { create } from "zustand";

export const useRenameErrorStore = create<{ message: string | null }>(() => ({ message: null }));
export const setRenameError = (message: string | null) => {
  if (useRenameErrorStore.getState().message !== message) useRenameErrorStore.setState({ message });
};
