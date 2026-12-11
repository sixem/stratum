// Finds the shells offered in menus. This only looks for files, so it runs at startup
// and again when Settings opens, in case a shell was installed meanwhile. FFmpeg is
// checked separately and only when needed (see modules/ffmpegStore).
import { useEffect } from "react";
import { getShellAvailability } from "@/api";
import { useShellStore } from "@/modules";

type UseShellAvailabilityOptions = {
  enabled: boolean;
  settingsOpen: boolean;
};

export const useShellAvailability = ({ enabled, settingsOpen }: UseShellAvailabilityOptions) => {
  const availability = useShellStore((state) => state.availability);
  const setAvailability = useShellStore((state) => state.setAvailability);
  const recheck = settingsOpen || availability === null;

  useEffect(() => {
    if (!enabled || !recheck) return;
    let mounted = true;
    void getShellAvailability()
      .then((result) => {
        if (mounted) setAvailability(result);
      })
      .catch(() => {
        if (mounted) setAvailability({ pwsh: false, wsl: false });
      });
    return () => {
      mounted = false;
    };
  }, [enabled, recheck, setAvailability]);

  return availability;
};
