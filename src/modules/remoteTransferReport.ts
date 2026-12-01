// Both SFTP transfer commands return the native queue's per-root outcomes.
import type { TransferOutcomeCounts, TransferTerminalStatus } from "@/types/fs";

export type RemoteTransferReport = {
  status: TransferTerminalStatus;
  counts: TransferOutcomeCounts;
  items: {
    index: number;
    outcome: "copied" | "moved" | "failed" | "skipped" | "cancelled" | "notStarted";
    result: { path: string; backup: string | null; warning: string | null } | null;
    error: string | null;
  }[];
  error: string | null;
};

type Action = "Move" | "Copy";
export type RemoteTransferNotice = { title: string; content: string };

// The command caller needs confirmed Cut paths and notices. Work reads the queue snapshot.
export function readRemoteTransferReport(paths: readonly string[], report: RemoteTransferReport, action: Action) {
  const movedPaths: string[] = [];
  const failures: string[] = [];
  const backups: string[] = [];
  const warnings: string[] = [];

  if (report.error) {
    const messages = report.status === "cancelled" ? warnings : failures;
    messages.push(report.error);
  }
  for (const item of report.items) {
    const path = paths[item.index];
    if (item.outcome === "moved" && path !== undefined) movedPaths.push(path);
    if (item.result?.backup) backups.push(item.result.backup);
    if (item.result?.warning) warnings.push(item.result.warning);
    if (item.error) {
      const messages = item.outcome === "cancelled" ? warnings : failures;
      messages.push(`${path ?? "Item"}: ${item.error}`);
    }
  }
  const sections: string[] = [];
  if (failures.length) sections.push(`Could not ${action.toLowerCase()}:\n${failures.join("\n")}`);
  if (backups.length) sections.push(`Original items were kept at:\n${backups.join("\n")}`);
  if (warnings.length) sections.push(warnings.join("\n"));
  if (!sections.length && report.status === "failed") {
    sections.push(`Could not ${action.toLowerCase()} all selected items.`);
  }

  let notice: RemoteTransferNotice | undefined;
  if (sections.length) {
    let title = warnings.length ? `${action} needs attention` : "Originals saved";
    if (report.status === "cancelled") title = `${action} cancelled`;
    if (report.status === "failed") title = `${action} failed`;
    notice = { title, content: sections.join("\n\n") };
  }
  return { movedPaths, notice };
}
