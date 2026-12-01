// Exercise the inline field and shared local-pane rename flow through Enter and blur.
import { useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { RenameField } from "@/components/primitives/RenameField";
import { useAppRenameFlow } from "@/hooks/ui/app/useAppRenameFlow";
import { useAppSelectionHandlers } from "@/hooks/ui/app/useAppSelectionHandlers";

const submitted: string[] = [];
const noop = () => {};
function Fixture({ name, hide, isDir }: { name: string; hide: boolean; isDir: boolean }) {
  const entry = { name, path: "C:\\fixture\\" + name, isDir };
  const selected = new Set([entry.path]);
  const rename = useAppRenameFlow({
    viewVisit: useRef(true), entryByPath: new Map(), indexMap: new Map(), viewParentPath: null,
    selected, gridNameHideExtension: hide, setSelection: noop, renameEntries: async () => null,
    renameEntry: async (_, nextName) => { submitted.push(nextName); return null; },
  });
  const { handleRenameStart } = useAppSelectionHandlers({
    ...rename, selected, clearSelection: noop, setSelection: noop, handleSelectItem: noop,
  });
  return <>
    <button onClick={() => handleRenameStart(entry)}>Rename</button>
    {rename.renameTarget && <RenameField isDir={isDir} value={rename.renameValue}
      onChange={rename.setRenameValue} onCancel={rename.handleRenameCancel} onCommit={rename.handleRenameCommit} />}
  </>;
}

async function run() {
  const root = createRoot(document.getElementById("root")!);
  async function check(name: string, initial: string, options: {
    edit?: string; expected?: string; blur?: boolean; hide?: boolean; isDir?: boolean; flipSetting?: boolean;
  } = {}) {
    const render = (hide: boolean) => flushSync(() => root.render(<Fixture name={name} hide={hide} isDir={!!options.isDir} />));
    const hidden = options.hide ?? true;
    render(hidden);
    flushSync(() => document.querySelector("button")!.click());
    const input = document.querySelector("input")!;
    if (input.value !== initial) throw Error("Wrong initial rename text for " + name);
    if (options.edit !== undefined) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      flushSync(() => {
        setValue.call(input, options.edit);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    if (options.flipSetting) render(!hidden);
    submitted.length = 0;
    flushSync(() => {
      if (options.blur) input.blur();
      else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const expected = options.expected === undefined ? [] : [options.expected];
    if (document.querySelector("input") || JSON.stringify(submitted) !== JSON.stringify(expected)) {
      throw Error(`${name}: expected ${JSON.stringify(expected)}, submitted ${JSON.stringify(submitted)}`);
    }
  }
  await check("report.txt.txt", "report.txt");
  await check("report.txt.txt", "report.txt", { blur: true, flipSetting: true });
  await check("\u00a0report.TxT.txt", "\u00a0report.TxT");
  await check("report.txt.txt", "report.txt", { edit: "report.txt.txt" });
  await check("report.txt.txt", "report.txt", { edit: "draft", expected: "draft.txt", flipSetting: true });
  await check("report.txt.txt", "report.txt", { edit: "draft.TxT", expected: "draft.TxT", blur: true });
  await check("report.txt.txt", "report.txt.txt", { hide: false, edit: "report.txt", expected: "report.txt" });
  await check("folder.txt.txt", "folder.txt.txt", { isDir: true, edit: "folder.txt", expected: "folder.txt" });
  root.unmount();
}
run().then(() => { document.documentElement.dataset.testResult = "passed"; }).catch(error => {
  document.documentElement.dataset.testResult = "failed";
  document.documentElement.dataset.testError = String(error);
});
