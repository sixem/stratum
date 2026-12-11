// Playback preferences and the FFmpeg executable used for media tools.
import { useEffect } from "react";
import { showFfmpegSetupPrompt } from "@/components/overlay/FfmpegSetupPrompt";
import { TooltipWrapper } from "@/components/overlay/Tooltip";
import { PressButton } from "@/components/primitives/PressButton";
import { ensureFfmpegStatus, useFfmpegStore, useSettingsStore } from "@/modules";
import { locateFfmpeg } from "./locateFfmpeg";
import { SettingsItem, type SettingsItemText } from "./SettingsItem";

export const MEDIA_SETTINGS_ITEMS = {
  galleryUpscale: {
    label: "Enlarge small media",
    description: "Scale small images and videos to fit the gallery.",
    keywords: "zoom upscale fit preview",
  },
  galleryAudio: {
    label: "Audio in gallery",
    description: "Include supported audio files in Quick Preview and Gallery.",
    keywords: "music playback mp3 wav flac",
  },
  mediaAutoplay: {
    label: "Autoplay media",
    description: "Play audio and video automatically in Quick Preview and Gallery.",
    keywords: "playback open paused music",
  },
  ffmpeg: {
    label: "FFmpeg",
    description: "Choose the executable used for media conversion.",
    keywords: "locate automatic path ffmpeg.exe",
  },
} satisfies Record<string, SettingsItemText>;

export const SettingsMediaSection = ({ sectionId }: { sectionId: string }) => {
  const galleryUpscale = useSettingsStore((state) => state.galleryUpscale);
  const galleryAudio = useSettingsStore((state) => state.galleryAudio);
  const mediaAutoplay = useSettingsStore((state) => state.videoAutoplay);
  const ffmpegPath = useSettingsStore((state) => state.ffmpegPath);
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const status = useFfmpegStore((state) => state.status);
  const checking = useFfmpegStore((state) => state.checking);
  const installing = useFfmpegStore((state) => state.installing);
  // Checked once per FFmpeg setting, not on every visit to Settings.
  useEffect(() => { void ensureFfmpegStatus(); }, [ffmpegPath]);
  const ffmpegStatus = installing ? "Installing…" : !status || checking ? "Checking…" : !status.available
    ? "Unavailable" : status.message ? "Using automatic" : "Available";
  const statusClass = status && !checking ? (status.available ? "is-ok" : "is-missing") : "";
  const ffmpegDetails = status?.message || status?.path;

  return (
    <section className="settings-section" id={sectionId}>
      <div className="settings-section-title">Gallery &amp; media</div>
      <SettingsItem item={MEDIA_SETTINGS_ITEMS.galleryUpscale}>
        <label className="settings-toggle">
          <input
            type="checkbox"
            aria-label={MEDIA_SETTINGS_ITEMS.galleryUpscale.label}
            checked={galleryUpscale}
            onChange={(event) => updateSettings({ galleryUpscale: event.currentTarget.checked })}
          />
          <span aria-hidden="true" />
        </label>
      </SettingsItem>
      <SettingsItem item={MEDIA_SETTINGS_ITEMS.galleryAudio}>
        <label className="settings-toggle">
          <input
            type="checkbox"
            aria-label={MEDIA_SETTINGS_ITEMS.galleryAudio.label}
            checked={galleryAudio}
            onChange={(event) => updateSettings({ galleryAudio: event.currentTarget.checked })}
          />
          <span aria-hidden="true" />
        </label>
      </SettingsItem>
      <SettingsItem item={MEDIA_SETTINGS_ITEMS.mediaAutoplay}>
        <label className="settings-toggle">
          <input
            type="checkbox"
            aria-label={MEDIA_SETTINGS_ITEMS.mediaAutoplay.label}
            checked={mediaAutoplay}
            onChange={(event) => updateSettings({ videoAutoplay: event.currentTarget.checked })}
          />
          <span aria-hidden="true" />
        </label>
      </SettingsItem>
      <SettingsItem
        item={MEDIA_SETTINGS_ITEMS.ffmpeg}
        details={(
          <TooltipWrapper text={ffmpegDetails ?? ""}>
            <span className={`settings-media-status ${statusClass}`}>{ffmpegStatus}</span>
          </TooltipWrapper>
        )}
      >
        <div className="settings-actions">
          {status && !status.available && (
            <PressButton type="button" className="btn ghost" onClick={showFfmpegSetupPrompt}>
              Get FFmpeg…
            </PressButton>
          )}
          <PressButton type="button" className="btn ghost" onClick={() => void locateFfmpeg(status?.path)}>
            Locate FFmpeg
          </PressButton>
          {ffmpegPath && (
            <PressButton type="button" className="btn ghost" onClick={() => updateSettings({ ffmpegPath: "" })}>
              Use automatic
            </PressButton>
          )}
          <PressButton type="button" className="btn ghost" disabled={checking || installing}
            onClick={() => void ensureFfmpegStatus(true)}>
            Check again
          </PressButton>
        </div>
      </SettingsItem>
    </section>
  );
};
