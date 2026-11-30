// Verify exposed title areas and the controls next to them remain usable.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { AboutModal } from "@/components/overlay/AboutModal";
import { OverlayPanelHeader } from "@/components/overlay/OverlayPanelHeader";
import { PromptModal } from "@/components/overlay/PromptModal";
import { ConversionModal } from "@/components/overlay/conversionModal/ConversionModal";
import { WelcomeSetup } from "@/components/overlay/welcome/WelcomeSetup";
import { WindowChromeBar } from "@/components/primitives/WindowChromeBar";
import { buildConversionModalDraft } from "@/hooks/ui/app/conversion/conversionDrafts";
import { usePromptStore } from "@/modules/promptStore";
import type { ConversionModalRequest } from "@/types";
import "@/styles/app.scss";

const wait = (ms = 250) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function element(selector: string) {
  const found = document.querySelector<HTMLElement>(selector);
  check(found, `Missing ${selector}`);
  return found;
}
function checkTopGrip(panelSelector: string, headerSelector: string) {
  const panel = element(panelSelector);
  const header = element(headerSelector);
  const bounds = panel.getBoundingClientRect();
  const hit = document.elementFromPoint(bounds.left + 40, bounds.top + 6);
  check(hit && header.contains(hit), `${headerSelector} does not cover the top padding`);
  check(hit.closest('[data-tauri-drag-region="deep"]') === header, `${headerSelector} is not draggable`);
}
function clickHit(selector: string) {
  const control = element(selector);
  const bounds = control.getBoundingClientRect();
  const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
  check(hit && control.contains(hit), `${selector} is covered by another element`);
  hit.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

async function run() {
  const root = createRoot(element("#root"));
  let clicked = 0;
  const mount = async (ui: React.ReactNode) => { flushSync(() => root.render(ui)); await wait(); };

  await mount(<div style={{ width: 700 }}>
    <OverlayPanelHeader title="Indexed search" actions={<button type="button" onClick={() => clicked++}>Close</button>} />
  </div>);
  checkTopGrip(".overlay-panel-header", ".overlay-panel-header");
  clickHit(".overlay-panel-header-actions button");
  check(clicked === 1, "The shared header action did not respond");

  await mount(<WindowChromeBar shellClassName="fixture-bar" dragRegionClassName="fixture-drag"
    leftSlot={<button type="button" onClick={() => clicked++}>Action</button>}
    windowControlsSlot={<button type="button" onClick={() => clicked++}>Close</button>} />);
  const chrome = element(".window-chrome-bar");
  check(chrome.dataset.tauriDragRegion === "deep", "Window chrome padding is not draggable");
  clickHit(".fixture-drag button");
  clickHit(".window-chrome-bar-controls button");
  check(clicked === 3, "Window chrome controls did not respond");
  check(element(".window-chrome-bar-controls").dataset.tauriDragRegion === "false", "Window controls must block dragging");

  await mount(<AboutModal open appName="Stratum" description="Description" version="0" buildMode="production"
    runtime="Test" platform="Windows" onClose={() => clicked++} />);
  checkTopGrip(".about-panel", ".about-header");
  clickHit(".about-close");
  check(clicked === 4, "The About close button was covered");
  clickHit(".about-links button");
  await wait();
  check(element(".notices-header").dataset.tauriDragRegion === "deep", "Notices header is not draggable");
  clickHit('.notices-header button');
  check(clicked === 5, "The notices close button did not respond");

  await mount(<WelcomeSetup onFinish={() => clicked++} />);
  checkTopGrip(".welcome-panel", ".welcome-header");
  clickHit(".welcome-header button");
  check(clicked === 6, "The welcome close button did not respond");

  const item = { path: "C:\\clip.mp4", name: "clip.mp4", kind: "video" as const, sourceExt: "mp4" };
  const request: ConversionModalRequest = { items: [item], paths: [item.path], sourceKinds: ["video"],
    quickTargetFormat: null, quickTargetKind: null };
  await mount(<ConversionModal open request={request} draft={buildConversionModalDraft(request)} runState={null}
    onDraftChange={() => {}} onConvert={() => {}} onClose={() => clicked++} />);
  checkTopGrip(".conversion-panel", ".conversion-header");
  clickHit(".conversion-header button");
  check(clicked === 7, "The conversion close button did not respond");

  await mount(<PromptModal />);
  flushSync(() => usePromptStore.getState().showPrompt({ title: "Rename", content: <input className="prompt-input" defaultValue="name" /> }));
  await wait();
  checkTopGrip(".prompt-panel", ".prompt-header");
  const input = element(".prompt-input") as HTMLInputElement;
  input.focus();
  check(document.activeElement === input && !input.closest('[data-tauri-drag-region="deep"]'), "Prompt input is blocked by the drag area");
  clickHit(".prompt-actions button");
  check(!usePromptStore.getState().prompt, "Prompt confirmation did not respond");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
