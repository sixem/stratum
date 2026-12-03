// Exercise gallery keyboard focus and persistent mute through the real overlay.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import { QuickPreviewOverlay } from "@/components/preview/QuickPreviewOverlay";
import { useSettingsStore } from "@/modules/settings.store";
import { staticLookupSource } from "@/lib/lookupStore";
import "@/styles/app.scss";

const wait = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function waitFor(condition: () => unknown, message: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (condition()) return;
    await wait(40);
  }
  throw new Error(message);
}
const press = (target: Element, key: string, options: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  flushSync(() => target.dispatchEvent(event));
  return event;
};

async function run() {
  const videoData = "data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAHyEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggHc7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDBXQYxMYXZmNjEuNy4xMDBEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIJ9uPUx7SEpGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JCwgWS6gTKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAwc3PWY8CLY8WIJ9uPUx7SEpFnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1tOeBAKOvgQAAgJADAJ0BKmQAMgAARwiFhYiZhIgCAgAGRiMUSrzTWdOnTp06dN8A/v+rUIAcU7trkbuPs4EAt4r3gQHxggGj8IED";
  const copied: string[] = [];
  mockIPC((command, args) => {
    if (command === "create_preview_grant") return "gallery-test";
    if (command === "set_clipboard_text") { copied.push(String(args.text)); return; }
    if (command === "get_file_clipboard") return { paths: [], mode: "copy", sequence: 1 };
    return null;
  });
  window.__TAURI_INTERNALS__.convertFileSrc = () => videoData;
  Object.defineProperty(document, "hasFocus", { value: () => true });
  localStorage.setItem("stratum.preview.volume", "0.45");
  localStorage.setItem("stratum.preview.audio-volume", "0.25");
  localStorage.removeItem("stratum.preview.muted");
  localStorage.setItem("stratum.preview.strip-open", "true");
  useSettingsStore.setState({ videoAutoplay: false });
  const items = Array.from({ length: 25 }, (_, index) => {
    const name = `video${index}.mp4`;
    return { name, path: `C:\\${name}`, isDir: false, size: 0, modified: 0 };
  });
  const activeIndex = 11;
  const cachedThumbnails = staticLookupSource(new Map([[items[activeIndex].path, "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"]]));
  const noMeta = staticLookupSource(new Map());
  let selected = "";
  const root = createRoot(document.getElementById("root")!);
  const render = (open: boolean) => flushSync(() => root.render(<QuickPreviewOverlay open={open}
    path={items[activeIndex].path} items={items} entryMeta={noMeta} thumbnails={cachedThumbnails} thumbnailsEnabled={false}
    onRequestMeta={async () => []} onRequestThumbs={() => {}} onSelectPreview={path => { selected = path; }}
    onClose={() => {}} smartTabJump={false} smartTabBlocked={false} />));
  render(true);
  await waitFor(() => document.querySelector(".quick-preview-media.is-video"), "Playback element missing");
  const video = document.querySelector<HTMLVideoElement>(".quick-preview-media.is-video")!;
  check(!video.hasAttribute("poster"), "Cached thumbnails should not appear on the video");
  await waitFor(() => video.readyState >= HTMLMediaElement.HAVE_METADATA || video.error,
    "Test video metadata did not load");
  check(!video.error, `Test video failed to load: ${video.error?.code}`);
  await waitFor(() => video.dataset.ready === "true", "The first video frame was not revealed");
  let currentTime = 20;
  Object.defineProperties(video, {
    duration: { value: 120 }, currentTime: { get: () => currentTime, set: (value: number) => { currentTime = value; } },
    videoWidth: { value: 100 }, videoHeight: { value: 50 }, seeking: { value: false },
    fastSeek: { value: (value: number) => { currentTime = value; } },
  });
  flushSync(() => video.dispatchEvent(new Event("loadedmetadata")));
  await waitFor(() => document.querySelector<HTMLElement>(".quick-preview-timeline")?.tabIndex === 0,
    "Timeline should be keyboard accessible");
  const timeline = document.querySelector<HTMLElement>(".quick-preview-timeline")!;
  timeline.setPointerCapture = () => {};
  const rect = timeline.getBoundingClientRect();
  flushSync(() => timeline.dispatchEvent(new PointerEvent("pointerdown", {
    bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: rect.left + 1, clientY: rect.top + 1,
  })));
  check(document.activeElement === timeline, "Clicking the timeline should give it keyboard focus");
  check(getComputedStyle(timeline).outlineStyle === "none", "Focused timeline should not have an outline");
  flushSync(() => timeline.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 })));
  press(timeline, "ArrowRight");
  check(currentTime === 25 && !selected, "Focused timeline should seek instead of navigating");
  press(timeline, "ArrowLeft");
  check(currentTime === 20, "Left arrow should seek backwards");
  press(timeline, "ArrowUp");
  check(selected === items[activeIndex - 1].path && currentTime === 20, "Up arrow should navigate even with the timeline focused");
  press(timeline, "ArrowDown");
  check(selected === items[activeIndex + 1].path && currentTime === 20, "Down arrow should navigate even with the timeline focused");
  const strip = document.querySelector<HTMLElement>(".quick-preview-strip")!;
  check(strip, "Gallery strip is missing");
  Object.defineProperty(strip, "clientHeight", { configurable: true, value: 170 });
  strip.getBoundingClientRect = () => ({ top: 30 } as DOMRect);
  const thumbnails = [...strip.querySelectorAll<HTMLElement>("[data-preview-index]")];
  check(thumbnails.some(item => item.dataset.previewIndex === "10") && thumbnails.some(item => item.dataset.previewIndex === "12"),
    "Expected thumbnails were not rendered");
  const menuTarget = thumbnails.find(item => item.dataset.previewIndex === "10")!;
  const selectionBeforeMenu = selected;
  flushSync(() => menuTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 800, clientY: 300 })));
  const menu = document.querySelector<HTMLElement>('.quick-preview .context-menu[data-open="true"]');
  check(menu && menu.textContent?.includes("Reveal in Stratum") && menu.textContent?.includes("Show in File Explorer"),
    "Local gallery actions should open on right-click");
  check(selected === selectionBeforeMenu, "Opening the menu should not change the active preview");
  const copyText = [...menu.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("Copy as text"));
  check(copyText, "Copy as text submenu missing");
  flushSync(() => copyText.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })));
  check(document.querySelector('.quick-preview .context-menu[data-open="true"]'), "Pointer press closed the menu before activation");
  flushSync(() => copyText.click());
  const copyPath = [...menu.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("Full path"));
  check(copyPath, "Full path action missing");
  flushSync(() => copyPath.click());
  await wait();
  check(copied.at(-1) === items[10].path, "Gallery menu must target the right-clicked item");
  check(!document.querySelector('.quick-preview .context-menu[data-open="true"]'), "Gallery menu did not close after the action");
  flushSync(() => menuTarget.focus());
  press(menuTarget, "ContextMenu");
  const keyboardMenu = document.querySelector<HTMLElement>('.quick-preview .context-menu[data-open="true"]');
  check(keyboardMenu, "Keyboard context menu did not open");
  const previousSelection = selected;
  press(document.activeElement!, "ArrowDown");
  check(selected === previousSelection, "Menu arrows should not navigate the gallery");
  press(document.activeElement!, "Escape");
  check(!document.querySelector('.quick-preview .context-menu[data-open="true"]'), "Escape did not dismiss the menu");
  for (const item of thumbnails) {
    const top = (Number(item.dataset.previewIndex) - 10) * 72 + 4;
    item.getBoundingClientRect = () => ({ top, bottom: top + 64 } as DOMRect);
  }
  press(timeline, "PageUp");
  check(selected === items[10].path && currentTime === 20, "Page Up should navigate to the first clipped thumbnail above");
  press(timeline, "PageDown");
  check(selected === items[12].path && currentTime === 20, "Page Down should navigate to the first clipped thumbnail below");
  strip.getBoundingClientRect = () => ({ top: -2000 } as DOMRect);
  Object.defineProperty(strip, "clientHeight", { configurable: true, value: 4000 });
  press(timeline, "PageUp");
  check(selected === items[0].path, "Page Up should reach the first item when all thumbnails are visible");
  press(timeline, "PageDown");
  check(selected === items[items.length - 1].path, "Page Down should reach the last item when all thumbnails are visible");
  const dialog = document.querySelector<HTMLElement>(".quick-preview")!;
  dialog.focus();
  press(dialog, "ArrowRight");
  check(selected === items[activeIndex + 1].path && currentTime === 20, "Unfocused timeline should leave arrows for navigation");

  const controlsHeight = document.querySelector<HTMLElement>(".quick-preview-controls")!.getBoundingClientRect().height;
  press(dialog, "m");
  check(video.muted && video.volume === 0.45 && localStorage.getItem("stratum.preview.muted") === "true", "Mute should preserve volume");
  check(document.querySelector<HTMLElement>(".quick-preview-controls")!.getBoundingClientRect().height === controlsHeight,
    "Mute should not change the controls height");
  check(document.querySelector('[aria-label="Unmute"]'), "Mute button should show its state");
  press(dialog, "m", { repeat: true });
  check(video.muted, "A held M key should not toggle repeatedly");
  render(false);
  render(true);
  await waitFor(() => {
    const reopened = document.querySelector<HTMLVideoElement>(".quick-preview-media.is-video");
    return reopened?.muted && reopened.volume === 0.45;
  }, "Mute should survive reopening the gallery");
  const reopened = document.querySelector<HTMLVideoElement>(".quick-preview-media.is-video")!;
  check(reopened?.muted && reopened.volume === 0.45, "Mute should survive reopening the gallery");
  flushSync(() => document.querySelector<HTMLButtonElement>('[aria-label="Unmute"]')!.click());
  check(!reopened.muted && reopened.volume === 0.45 && localStorage.getItem("stratum.preview.muted") === "false", "Unmute should restore the previous level");
  flushSync(() => document.querySelector<HTMLButtonElement>('[aria-label="Preview volume 45%"]')!.click());
  const range = document.querySelector<HTMLInputElement>('[aria-label="Preview volume"]')!;
  const setVolume = (value: string) => flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(range, value);
    range.dispatchEvent(new Event("input", { bubbles: true }));
  });
  setVolume("0");
  check(reopened.muted && reopened.volume === 0.45, "Moving the slider to zero should preserve the previous level");
  setVolume("0.75");
  check(!reopened.muted && reopened.volume === 0.75 && localStorage.getItem("stratum.preview.volume") === "0.75", "Adjusting volume while muted should unmute");
  check(localStorage.getItem("stratum.preview.audio-volume") === "0.25", "Mute should preserve the separate audio level");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
