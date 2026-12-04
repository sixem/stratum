// Error prompts for remote actions. Shows the backend's message, or a plain
// fallback when the error carries none, and stays quiet for cancelled transfers.
import { getTransferErrorMessage, isTransferCancelledError } from "@/hooks/domain/filesystem/transferJobErrors";
import { usePromptStore } from "@/modules/promptStore";

export const showRemoteError = (title: string, error: unknown, fallback = "Something went wrong.") => {
  if (isTransferCancelledError(error)) return;
  usePromptStore.getState().showPrompt({
    title, content: getTransferErrorMessage(error, fallback), confirmLabel: "OK", cancelLabel: null,
  });
};
