// Lets the user choose ffmpeg.exe with the system picker, or type a path if the
// picker is unavailable. Used by Settings and the "FFmpeg needed" dialog.
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { usePromptStore, useSettingsStore } from "@/modules";

const showLocatePrompt = () => {
  const { ffmpegPath, updateSettings } = useSettingsStore.getState();
  let pendingPath = ffmpegPath;
  const savePath = () => updateSettings({ ffmpegPath: pendingPath.trim() });

  usePromptStore.getState().showPrompt({
    title: "Locate FFmpeg",
    content: (
      <div className="prompt-field">
        <span className="prompt-label">FFmpeg path</span>
        <input
          className="prompt-input"
          type="text"
          aria-label="FFmpeg path"
          placeholder="C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe"
          defaultValue={ffmpegPath}
          autoFocus
          onChange={(event) => { pendingPath = event.currentTarget.value; }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            savePath();
            usePromptStore.getState().hidePrompt();
          }}
        />
      </div>
    ),
    confirmLabel: "Save",
    cancelLabel: "Cancel",
    aboveOverlays: true,
    onConfirm: savePath,
  });
};

// Resolves to whether a new path was saved. `defaultPath` opens the picker there.
export const locateFfmpeg = async (defaultPath?: string | null): Promise<boolean> => {
  if ("__TAURI_INTERNALS__" in globalThis || "__TAURI__" in globalThis) {
    try {
      const selection = await openDialog({
        multiple: false,
        directory: false,
        title: "Locate FFmpeg",
        filters: [{ name: "Executable", extensions: ["exe"] }],
        defaultPath: defaultPath || undefined,
      });
      if (typeof selection === "string" && selection.trim()) {
        useSettingsStore.getState().updateSettings({ ffmpegPath: selection.trim() });
        return true;
      }
      return false;
    } catch {
      // Keep path entry available if the system picker fails.
    }
  }
  showLocatePrompt();
  return false;
};
