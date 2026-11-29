// Check real appearance controls at wide and narrow settings widths.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { SettingsFlairSection } from "@/components/settings/SettingsFlairSection";
import "@/styles/app.scss";

function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

async function run() {
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<div className="settings-panel" style={{ width: 900, height: "auto", opacity: 1, transform: "none" }}>
    <SettingsFlairSection sectionId="appearance" open={false} />
  </div>));
  const panel = document.querySelector<HTMLElement>(".settings-panel")!;
  const row = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.closest<HTMLElement>(".settings-item")!;
  const inspect = (label: string) => {
    const item = row(label);
    const text = item.firstElementChild!.getBoundingClientRect();
    const group = item.querySelector<HTMLElement>(".settings-pills-shell")!.getBoundingClientRect();
    const bounds = item.getBoundingClientRect();
    check(group.left >= text.right + 11, `${label} overlaps its description`);
    check(Math.abs(group.right - bounds.right) < 1, `${label} is not right-aligned`);
    check(Math.abs((group.top + group.bottom) - (text.top + text.bottom)) < 2, `${label} is not on the same line`);
    const buttons = [...item.querySelectorAll<HTMLElement>(".settings-pill")];
    check(buttons.every(button => Math.abs(button.offsetTop - buttons[0].offsetTop) < 1), `${label} choices wrapped`);
    return { item, text, group };
  };

  const accent = inspect("Accent color");
  const pin = inspect("Pin shape");
  check(accent.text.width + 50 < pin.text.width, "Text columns should respond to their content");
  const viewport = accent.item.querySelector<HTMLElement>(".settings-pills")!;
  check(viewport.scrollWidth <= viewport.clientWidth + 1, "Accent choices should fit when there is enough space");

  panel.style.width = "500px";
  const narrow = inspect("Accent color");
  inspect("Pin shape");
  const narrowViewport = narrow.item.querySelector<HTMLElement>(".settings-pills")!;
  check(narrowViewport.scrollWidth > narrowViewport.clientWidth, "Choices should scroll when space is limited");
  narrowViewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
  check(narrowViewport.scrollLeft > 0, "Overflowing choices should respond to the mouse wheel");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
