// Check submenu destinations and folder covers for case-sensitive siblings.
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useTabDropSubmenu } from "@/hooks/domain/filesystem/useTabDropSubmenu";
import { useGridFolderSamples } from "@/components/explorer/fileGrid/useGridFolderSamples";
import { bumpDirectoryChildVersion, useDirectoryChildStateRevision } from "@/modules/directoryChildState";

const paths = ["C:\\work\\Src", "C:\\work\\src"];
const children = [paths[0] + "\\Upper", paths[1] + "\\Lower"];
const samples = [paths[0] + "\\upper.jpg", paths[1] + "\\lower.jpg"];
const thumbnails = new Map(samples.map((path, index) => [path, `thumbnail-${index}`]));
const calls = new Map<string, number>();
let menu: ReturnType<typeof useTabDropSubmenu>;
let covers: ReturnType<typeof useGridFolderSamples>;

mockIPC(async (command, args: any) => {
  if (command === "list_dir") {
    const index = paths.indexOf(args.path);
    if (index < 0) throw Error(`Unexpected listing: ${args.path}`);
    calls.set(args.path, (calls.get(args.path) ?? 0) + 1);
    return { entries: [{ name: index ? "Lower" : "Upper", path: children[index], isDir: true }], totalCount: 1 };
  }
  if (command === "list_folder_thumb_samples_batch") {
    return args.folderPaths.map((path: string) => ({
      folderPath: path, samplePath: samples[paths.indexOf(path)], status: "ok",
    }));
  }
  return [];
}, { shouldMockEvents: true });

const noRequests = () => {};
function Fixture() {
  const revision = useDirectoryChildStateRevision();
  menu = useTabDropSubmenu({ enabled: true, includeSubfolders: true, includeParent: false });
  covers = useGridFolderSamples({
    viewKey: "main", folderPaths: paths, interactionActive: false, loading: false,
    onRequestThumbs: noRequests, thumbnailFolders: true, thumbnailSvgs: true,
    thumbnailVideos: true, thumbnailsEnabled: true, thumbSource: thumbnails,
    directoryChildRevision: revision,
  });
  return null;
}

async function wait(check: () => unknown, message: string) {
  for (let i = 0; i < 160; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw Error(message);
}

async function show(index: number) {
  menu.updateTarget({ kind: "tab", tabId: "tab", path: paths[index] });
  await wait(() => menu.submenu.hostPath === paths[index] && !menu.submenu.loading &&
    menu.submenu.items[0]?.path === children[index], `Wrong submenu for ${paths[index]}`);
}

async function run() {
  createRoot(document.getElementById("root")!).render(<Fixture />);
  await wait(() => menu && covers, "Fixture did not mount");
  await wait(() => covers.folderThumbSource.size === 2, "Both folder covers should load independently");
  for (let i = 0; i < paths.length; i++) {
    if (covers.folderThumbSource.get(paths[i])?.path !== samples[i]) throw Error("Wrong folder cover");
  }
  await show(0);
  await show(1);
  await show(0);
  if (calls.get(paths[0]) !== 1 || calls.get(paths[1]) !== 1) throw Error("Folder caches were not independent");
  menu.updateTarget({ kind: "tab-destination", tabId: "tab", path: children[0].toLowerCase() });
  await wait(() => menu.submenu.hostTabId === null, "A different-case destination must not match");

  // On ordinary Windows folders, another capitalization may name the same path.
  bumpDirectoryChildVersion("c:\\WORK\\SRC");
  await show(0);
  await show(1);
  if (calls.get(paths[0]) !== 2 || calls.get(paths[1]) !== 2) throw Error("Case aliases did not invalidate the caches");
}

run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error?.stack ?? error);
});
