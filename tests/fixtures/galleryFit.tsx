// Check gallery fit and reveal behavior using the real preview hooks and stage.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { PreviewStage } from "@/components/preview/PreviewStage";
import { usePreviewMediaLifecycle } from "@/components/preview/usePreviewMediaLifecycle";
import { useQuickPreviewInput } from "@/components/preview/useQuickPreviewInput";
import "@/styles/app.scss";

const wait = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const image = (width: number, height: number) => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="red"/></svg>`,
)}`;

function Gallery({ src, upscale, kind }: { src: string; upscale: boolean; kind: "image" | "video" }) {
  const input = useQuickPreviewInput({
    open: true, upscale, playable: false, stripOpen: false, previewItems: [], activeIndex: -1,
    activePath: src, onSelectPreview: () => {}, smartTabJump: false, smartTabBlocked: false,
  });
  const media = usePreviewMediaLifecycle({
    open: true, path: src, src, previewSessionKey: src, mediaRef: input.mediaRef,
    resetViewport: input.resetViewport, fitMediaToViewport: input.fitMediaToViewport,
    canUseExternalActions: false,
  });
  const size = media.mediaSize;
  return <PreviewStage src={src} label="Media" kind={kind} analyseAudio={false} playbackKey={src}
    mediaAutoplay={false} isReady={media.loadState === "ready" && media.loadedSrc === src}
    isLoading={media.loadState === "loading"} dragging={input.dragging} transforming={input.transforming}
    mediaStyle={{ width: size?.width, height: size?.height, maxWidth: "none", maxHeight: "none", transform: `scale(${input.zoom})` }}
    mediaVolume={1} mediaMuted={false} offset={input.offset} stageRef={input.stageRef} mediaRef={input.mediaRef}
    onWheel={input.handleWheel} onPointerDown={input.handlePointerDown} onPointerMove={input.handlePointerMove}
    onPointerUp={input.handlePointerUp} onPointerCancel={input.handlePointerCancel}
    onImageLoad={media.handleImageLoad} onPlaybackMetadata={media.handlePlaybackMetadata} onPlaybackData={media.handlePlaybackData}
    onPlaybackPlay={media.handlePlaybackPlay} onPlaybackPause={media.handlePlaybackPause}
    onMediaError={media.handleMediaError} errorContent={null} />;
}

async function run() {
  const style = document.createElement("style");
  style.textContent = ".quick-preview-stage { width: 400px; height: 300px; }";
  document.head.append(style);
  const root = createRoot(document.getElementById("root")!);
  const small = image(100, 50);
  const tall = image(100, 300);
  const render = (src: string, upscale: boolean, kind: "image" | "video" = "image") =>
    flushSync(() => root.render(<Gallery src={src} upscale={upscale} kind={kind} />));
  const media = () => document.querySelector<HTMLElement>(".quick-preview-media")!;
  const size = () => media().getBoundingClientRect();
  const near = (a: number, b: number) => Math.abs(a - b) < 1;

  render(small, false);
  await wait(300);
  check(media()?.dataset.ready === "true" && near(size().width, 100), "Default should retain natural size");
  render(small, true);
  await wait(300);
  check(near(size().width, 400) && near(size().height, 200), "Small media should fill the frame without cropping");

  let wrongReveal = false;
  const observer = new MutationObserver(() => {
    if (media()?.dataset.ready === "true" && !near(size().height, 300)) wrongReveal = true;
  });
  observer.observe(document.getElementById("root")!, { attributes: true, childList: true, subtree: true });
  render(tall, true);
  await wait(300);
  observer.disconnect();
  check(!wrongReveal && near(size().width, 100) && near(size().height, 300), "New media was revealed before fitting");

  render(image(800, 100), true);
  await wait(300);
  check(near(size().width, 400) && near(size().height, 50), "Large media should fit without cropping");

  render("data:video/webm;base64,AA==", true, "video");
  const video = media() as HTMLVideoElement;
  let videoReadyState = HTMLMediaElement.HAVE_METADATA;
  Object.defineProperties(video, { videoWidth: { value: 100 }, videoHeight: { value: 50 },
    readyState: { get: () => videoReadyState } });
  flushSync(() => video.dispatchEvent(new Event("loadedmetadata")));
  check(video.dataset.ready === "false" && !video.hasAttribute("poster"),
    "Video should stay hidden without a thumbnail until its first frame is ready");
  videoReadyState = HTMLMediaElement.HAVE_CURRENT_DATA;
  flushSync(() => video.dispatchEvent(new Event("loadeddata")));
  check(media()?.dataset.ready === "true" && near(size().width, 400) && near(size().height, 200),
    "Video should be fitted before it is revealed");

  render(image(1, 1), true);
  await wait(300);
  check(near(size().width, 300), "Very small media should fit the frame");
  const stage = document.querySelector<HTMLElement>(".quick-preview-stage")!;
  stage.dispatchEvent(new WheelEvent("wheel", { deltaY: 200, bubbles: true, cancelable: true }));
  await wait();
  check(size().width > 200 && size().width < 300, "Manual zoom should not jump when the fit exceeds the usual zoom limit");
  stage.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true, cancelable: true }));
  await wait();
  check(size().width > 300, "Manual zoom should allow enlarging beyond the initial fit");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
