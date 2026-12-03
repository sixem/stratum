// Exercise drag, selection and reopening on a scrollable virtual filmstrip in Edge.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { QuickPreviewStrip } from "@/components/preview/QuickPreviewStrip";
import { staticLookupSource } from "@/lib/lookupStore";
import "@/styles/app.scss";

const items = Array.from({ length: 100 }, (_, i) => ({
  name: `photo${i}.jpg`, path: `C:\\photos\\photo${i}.jpg`, isDir: false, size: 1, modified: 1,
}));
const wait = () => new Promise(resolve => setTimeout(resolve, 30));
function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }

const noThumbnails = staticLookupSource(new Map<string, string>());

async function run() {
  const root = createRoot(document.getElementById("root")!);
  let photos = items;
  let selected = items[0].path;
  const render = (open = true) => flushSync(() => root.render(open ? (
    <QuickPreviewStrip open items={photos} activeIndex={photos.findIndex(item => item.path === selected)}
      entryMeta={new Map()} thumbnails={noThumbnails} thumbnailsEnabled={false} onRequestMeta={async () => []}
      onRequestThumbs={() => {}} onSelect={path => { selected = path; }} onOpenContextMenu={() => {}} contextMenuOpen={false} />
  ) : null));
  const strip = () => document.querySelector<HTMLElement>(".quick-preview-strip")!;
  render();
  const rail = strip();
  // Synthetic pointer events cannot acquire browser pointer capture.
  rail.setPointerCapture = () => {};
  const pointer = (type: string, clientY: number) => flushSync(() => rail.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientY }),
  ));
  pointer("pointerdown", 1000);
  pointer("pointermove", 280);
  for (let i = 0; i < 30 && rail.dataset.dragging !== "true"; i++) await wait();
  check(rail.dataset.dragging === "true" && rail.scrollTop === 720, "Dragging did not scroll ten thumbnails");
  pointer("pointerup", 280);
  await wait();
  check(rail.scrollTop === 720 && selected === items[0].path, "Releasing the drag changed the position or selection");

  // A refresh that reindexes the same selection must also leave the user's scroll alone.
  photos = [{ ...items[0], name: "new.jpg", path: "C:\\photos\\new.jpg" }, ...photos];
  render();
  check(rail.scrollTop === 720, "A listing refresh recentered the same image");
  const pick = rail.querySelector<HTMLButtonElement>('[data-preview-index="11"]');
  check(pick, "The browsed thumbnail was not rendered");
  pick.click();
  check(selected === photos[11].path, "The browsed thumbnail could not be selected after dragging");
  render();
  const centered = (index: number) => index * 72 - (rail.clientHeight - 72) / 2;
  check(rail.scrollTop === centered(11), "Selecting a visible thumbnail did not center it");
  selected = photos[75].path;
  render();
  check(rail.scrollTop === centered(75), "An offscreen selection did not center");
  rail.scrollTop = 0;
  render(false);
  render();
  check(strip().scrollTop === 75 * 72 - (strip().clientHeight - 72) / 2, "Reopening lost the selected image");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
