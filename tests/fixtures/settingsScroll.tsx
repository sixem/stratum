// Check settings scroll edges and search typography in the actual overlay.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import { SettingsOverlay } from "@/components/overlay/SettingsOverlay";
import "@/styles/app.scss";

const wait = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

async function run() {
  mockIPC(() => null, { shouldMockEvents: true });
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<SettingsOverlay open onClose={() => {}} />));
  await wait(200);
  const button = document.querySelector<HTMLButtonElement>("#settings-keybinds-category")!;
  flushSync(() => button.click());
  await wait(200);
  const viewport = document.querySelector<HTMLElement>(".settings-content")!;
  const frame = document.querySelector<HTMLElement>(".settings-content-frame")!;
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!;
  const footer = document.querySelector<HTMLElement>(".settings-footer")!;
  check(viewport.scrollHeight > viewport.clientHeight, "The shortcuts should overflow");
  check(!frame.hasAttribute("data-scroll-top") && frame.hasAttribute("data-scroll-bottom"), "Only the bottom shadow should show at the top");
  check(Math.abs(frame.getBoundingClientRect().top - search.parentElement!.getBoundingClientRect().bottom) < 1, "Content should meet the search field");
  check(Math.abs(frame.getBoundingClientRect().bottom - footer.getBoundingClientRect().top) < 1, "Content should meet the footer");
  check(getComputedStyle(search).fontWeight === "500", "Search should use medium weight");
  viewport.scrollTop = viewport.scrollHeight;
  viewport.dispatchEvent(new Event("scroll"));
  check(frame.hasAttribute("data-scroll-top") && !frame.hasAttribute("data-scroll-bottom"), "Only the top shadow should show at the bottom");
  viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2;
  viewport.dispatchEvent(new Event("scroll"));
  check(frame.hasAttribute("data-scroll-top") && frame.hasAttribute("data-scroll-bottom"), "Both shadows should show in the middle");
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "no matching settings here");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await wait(200);
  check(!frame.hasAttribute("data-scroll-top") && !frame.hasAttribute("data-scroll-bottom"), "Shadows should disappear when content fits");
  root.unmount();
}
run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
