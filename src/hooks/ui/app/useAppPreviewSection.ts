// Preview section container for App.tsx.
// Keeps quick-preview state and refs together. The previewed entry's metadata
// is read inside the preview overlay, so metadata loading does not re-render
// the app shell.
import { useRef } from "react";
import { useQuickPreview } from "@/hooks/ui/view/useQuickPreview";

type UseAppPreviewSectionOptions = Parameters<typeof useQuickPreview>[0];

export const useAppPreviewSection = (quickPreviewOptions: UseAppPreviewSectionOptions) => {
  const previewOpenRef = useRef(false);
  const {
    previewOpen,
    previewPath,
    previewGallery,
    mainPreview,
    bottomPreview,
    indexedPreview,
    openPreview,
    selectPreview,
    closePreview,
    handlePreviewRelease,
  } = useQuickPreview(quickPreviewOptions);

  previewOpenRef.current = previewOpen;

  return {
    previewOpenRef,
    previewOpen,
    previewPath,
    previewGallery,
    mainPreview,
    bottomPreview,
    indexedPreview,
    openPreview,
    selectPreview,
    closePreview,
    handlePreviewRelease,
  };
};
