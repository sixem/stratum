// Exercise a remote gallery menu and reveal through the actual pane and tab controllers.
import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import { QuickPreviewOverlay } from "@/components/preview/QuickPreviewOverlay";
import { RemoteTabPane } from "@/components/remote/RemoteTabPane";
import { useTabSession } from "@/hooks/domain/session/useTabSession";
import { useBottomPaneStore } from "@/modules/bottomPaneStore";
import { useGalleryReveal } from "@/modules/galleryReveal";
import { useRemoteHosts } from "@/modules/remoteHosts";
import { usePromptStore } from "@/modules/promptStore";
import { createSessionTab, useBottomSessionStore, useSessionStore } from "@/modules/sessionStore";
import { useSettingsStore } from "@/modules/settings.store";
import { staticLookupSource } from "@/lib/lookupStore";
import "@/styles/app.scss";

const wait = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(test: () => unknown, message: string) {
  for (let i = 0; i < 100; i++) { if (test()) return; await wait(); }
  throw new Error(message);
}
const entries = ["first.jpg", "second.jpg"].map(name => ({
  name, path: `/srv/${name}`, isDir: false, isSymlink: false, size: 10, modified: 1,
}));
const noop = () => {};
const preview = { registerSource: () => noop, onPress: () => false, open: noop };
let includeSecond = true;
let clipboard = "";
let setGalleryOpen: (open: boolean) => void;

function Pane({ bottom }: { bottom?: boolean }) {
  const store = bottom ? useBottomSessionStore : useSessionStore;
  const [path, setPath] = useState("C:\\other");
  const loadDir = useCallback(async (next: string) => { setPath(next); }, []);
  const clearDir = useCallback(() => {}, []);
  const tabs = useTabSession({ useStore: store, currentPath: path, loadingPath: null, loadDir, clearDir,
    keepFilterOnNavigation: false });
  const pane = bottom ? "bottom" : "main";
  return <main data-file-pane={pane} tabIndex={-1} style={{ height: 280 }}>
    {tabs.activeTab?.kind === "remote" && <RemoteTabPane pane={pane} tab={tabs.activeTab} preview={preview} />}
  </main>;
}

const noMeta = staticLookupSource(new Map());
const noThumbnails = staticLookupSource(new Map<string, string>());

function Fixture({ tabId }: { tabId: string }) {
  const [open, setOpen] = useState(true);
  setGalleryOpen = setOpen;
  return <div className="app-shell" data-preview={open}>
    <Pane /><Pane bottom />
    {open && <QuickPreviewOverlay open path={entries[0].path} remote={{ profileId: "host", sessionId: 7 }}
      origin={{ pane: "bottom", tabId, tabPath: "/alias", folderPath: "/srv", search: "second" }} items={entries}
      entryMeta={noMeta} thumbnails={noThumbnails} thumbnailsEnabled={false}
      onRequestMeta={async () => []} onRequestThumbs={noop} onSelectPreview={noop}
      onClose={() => setOpen(false)} smartTabJump={false} smartTabBlocked={false} />}
  </div>;
}

const openSecondMenu = () => {
  const thumb = document.querySelector<HTMLElement>('[data-preview-index="1"]');
  check(thumb, "Second thumbnail is missing");
  flushSync(() => thumb.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, button: 2, clientX: 800, clientY: 200,
  })));
  const menu = document.querySelector<HTMLElement>('.quick-preview .context-menu[data-open="true"]');
  check(menu, "Remote gallery menu is missing");
  return menu;
};
const clickAction = (menu: HTMLElement, label: string) => {
  const button = [...menu.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === label);
  check(button, `Missing ${label}`);
  flushSync(() => button.click());
};

async function run() {
  mockIPC((command, args) => {
    if (command === "remote_begin_listing") return "listing";
    if (command === "remote_list") return { path: "/srv", sessionId: 7,
      entries: includeSecond ? entries : entries.slice(0, 1), omittedEntries: 0 };
    if (command === "set_remote_clipboard") { clipboard = String(args.text); return 42; }
    if (command === "get_file_clipboard") return { paths: [], mode: "copy", sequence: 42 };
    return null;
  });
  localStorage.setItem("stratum.preview.strip-open", "true");
  useSettingsStore.setState({ remoteThumbnails: false, remoteVideoThumbnails: false, showParentEntry: false, confirmRemoteOpen: true });
  useRemoteHosts.setState({ profiles: [{ id: "host", name: "Host", destination: "example.test", startPath: "" }],
    connections: { host: { status: "connected", sessionId: 7, epoch: 1, path: "/" } } });
  useBottomPaneStore.setState({ open: true, active: true, navigation: null });
  const main = createSessionTab("C:\\other");
  const local = createSessionTab("C:\\other");
  const base = createSessionTab("");
  const remote = { ...base, kind: "remote" as const, remote: { hostId: "host", path: "/alias" }, crumbTrailPath: "/alias", search: "second" };
  useSessionStore.setState({ tabs: [main], activeTabId: main.id });
  useBottomSessionStore.setState({ tabs: [local, remote], activeTabId: local.id });
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(<Fixture tabId={remote.id} />));
  await wait(200);
  let menu = openSecondMenu();
  check(menu.textContent?.includes("Show local copies") && !menu.textContent?.includes("File Explorer"),
    "Remote menu should expose local copies without claiming the remote file is local");
  clickAction(menu, "Copy");
  await until(() => clipboard, "Remote copy did not reach the clipboard");
  check(clipboard === "example.test:/srv/second.jpg", "Remote copy used the active preview instead of the clicked item");
  menu = openSecondMenu();
  clickAction(menu, "Properties");
  check(usePromptStore.getState().prompt?.aboveOverlays === true &&
    (usePromptStore.getState().prompt?.content as any)?.props?.item?.path === entries[1].path,
  "Remote properties should target the clicked file and appear above the gallery");
  usePromptStore.getState().hidePrompt();
  menu = openSecondMenu();
  clickAction(menu, "Show local copies…");
  check(usePromptStore.getState().prompt?.aboveOverlays === true &&
    (usePromptStore.getState().prompt?.content as any)?.props?.source?.path === entries[1].path,
  "Local copies should target the clicked file and appear above the gallery");
  usePromptStore.getState().hidePrompt();
  menu = openSecondMenu();
  clickAction(menu, "Open in default app");
  check(usePromptStore.getState().prompt?.title === "second.jpg" && usePromptStore.getState().prompt?.aboveOverlays,
    "Opening a remote file should use the existing download confirmation");
  usePromptStore.getState().hidePrompt();
  menu = openSecondMenu();
  clickAction(menu, "Reveal in Stratum");
  await until(() => useBottomSessionStore.getState().activeTabId === remote.id, "Reveal did not focus the source tab");
  await until(() => document.querySelector('[data-file-pane="bottom"] [data-remote-path="/srv/second.jpg"][aria-selected="true"]'),
    "Reveal did not select the remote item");
  check(useBottomSessionStore.getState().tabs.length === 2, "Reveal created an extra tab");
  check(useBottomSessionStore.getState().tabs.find(tab => tab.id === remote.id)?.search === "second",
    "Reveal should keep the source tab's unchanged search");

  includeSecond = false;
  flushSync(() => setGalleryOpen(true));
  await wait(100);
  clickAction(openSecondMenu(), "Reveal in Stratum");
  await until(() => !useGalleryReveal.getState().remote && !useGalleryReveal.getState().request,
    "Stale remote reveal did not finish");
  await until(() => !document.querySelector('[data-file-pane="bottom"] [data-remote-path="/srv/second.jpg"]'),
    "Stale remote result remained selected after refresh");
  root.unmount();
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
