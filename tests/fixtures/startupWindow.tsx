// Verify window startup ordering and the indexed-search opener's focus styling.
import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { PathInputsBar } from "@/components/explorer/PathInputsBar";
import { useWindowSize, restoreWindowSize } from "@/hooks/perf/resize/useWindowSize";
import { useModalFocusTrap } from "@/hooks/ui/app/useModalFocusTrap";
import { revealStartupWindow } from "@/lib/startupWindow";
import { useIndexedSearchUiStore } from "@/modules/indexedSearchUiStore";
import "@/styles/app.scss";

function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function Modal() {
  const open = useIndexedSearchUiStore(state => state.open);
  const close = useIndexedSearchUiStore(state => state.closeModal);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useModalFocusTrap({ open, containerRef: root, initialFocusRef: input });
  return open ? <div ref={root}><input ref={input} aria-label="Indexed query" /><button onClick={close}>Close</button></div> : null;
}

function Fixture() {
  useWindowSize();
  return <div className="app-shell"><PathInputsBar path="C:\\" search="" indexedSearchEnabled
    onPathChange={() => {}} onSearchChange={() => {}} onSubmit={() => {}} onRefresh={() => {}} loading={false} />
    <Modal /></div>;
}

async function run() {
  const calls: string[] = [];
  let rejectSize = false;
  let restoredSize: { width: number; height: number } | undefined;
  let shellAtShow = false;
  mockWindows("main");
  mockIPC((command, args) => {
    calls.push(command);
    if (command === "plugin:window|set_size") {
      if (rejectSize) throw new Error("size unavailable");
      const value = JSON.parse(JSON.stringify(args.value)) as { Logical?: { width: number; height: number } };
      restoredSize = value.Logical;
    }
    if (command === "plugin:window|show") shellAtShow = Boolean(document.querySelector(".app-shell"));
    if (command === "plugin:window|scale_factor") return 1;
    return null;
  }, { shouldMockEvents: true });
  localStorage.setItem("stratum.window", JSON.stringify({ version: 1, size: { width: 1440, height: 900 } }));
  await restoreWindowSize();
  check(restoredSize?.width === 1440 && restoredSize?.height === 900, "Saved size was not restored");
  check(calls.includes("plugin:window|set_size") && !calls.includes("plugin:window|show"), "Size must be restored before showing");
  rejectSize = true;
  await restoreWindowSize();
  rejectSize = false;

  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<Fixture />));
  await Promise.all([revealStartupWindow(), revealStartupWindow()]);
  check(calls.filter(call => call === "plugin:window|show").length === 1, "Window should only be shown once");
  check(shellAtShow, "Window was shown before the shell mounted");
  check(document.documentElement.dataset.startup === "entering", "Startup transition did not begin");
  const animation = getComputedStyle(document.querySelector<HTMLElement>(".app-shell")!).animationName;
  check(window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? animation === "none" : animation === "app-startup-reveal", "Startup animation should respect reduced motion");

  const field = document.querySelector<HTMLElement>(".search-field")!;
  const input = document.querySelector<HTMLInputElement>('.search-input')!;
  const opener = document.querySelector<HTMLButtonElement>('[aria-label="Open indexed search"]')!;
  opener.focus();
  flushSync(() => opener.click());
  check(document.activeElement?.getAttribute("aria-label") === "Indexed query", "Indexed search did not receive focus");
  flushSync(() => document.querySelector<HTMLButtonElement>(".app-shell > div:last-child button")!.click());
  check(document.activeElement === opener, "Closing indexed search should restore keyboard focus");
  check(getComputedStyle(field).boxShadow === "none", "Indexed-search button incorrectly highlights the search field");
  input.focus();
  check(getComputedStyle(field).boxShadow !== "none", "Focused search input should retain its highlight");
  await wait(300);
  check(!document.documentElement.dataset.startup, "Startup transition should finish");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
