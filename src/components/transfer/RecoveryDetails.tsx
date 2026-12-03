// Recovery stays in Work even after every ordinary job has been cleared.
import { useState } from "react";
import { toMessage } from "@/lib/fsUtils";
import { acknowledgeRecovery, checkInterruptedOperations, refreshRecovery, useRecovery, type RecoveryAction, type RecoveryDetail } from "@/modules/remoteRecovery";
import { connectRemote, useRemoteHosts } from "@/modules/remoteHosts";

function RecoveryItem({ item }: { item: RecoveryDetail }) {
  const [busy, setBusy] = useState<RecoveryAction | "connect" | null>(null);
  const [error, setError] = useState("");
  const profile = useRemoteHosts(s => s.profiles.find(p => p.destination === item.host));
  const connection = useRemoteHosts(s => profile ? s.connections[profile.id] : undefined);
  const session = profile && connection?.status === "connected" && connection.sessionId !== undefined
    ? { profileId: profile.id, sessionId: connection.sessionId } : null;
  const canRetry = item.actions.includes("retry");
  const upload = item.kind === "upload";
  const act = async (action: RecoveryAction | "connect") => {
    setBusy(action);
    setError("");
    try {
      // Connecting runs the same recovery check as a manual retry.
      if (action === "connect") { if (profile) await connectRemote(profile); }
      else if (action === "acknowledge") await acknowledgeRecovery(item);
      else if (session) await checkInterruptedOperations(session.profileId, session.sessionId, item.host, { fromWork: true });
    } catch (cause) { setError(toMessage(cause, "Could not update recovery.")); }
    finally { setBusy(null); }
  };
  return <article className="recovery-item">
    <strong>{item.kind === "delete" ? "Interrupted delete" : item.kind === "move" ? "Interrupted move" : upload ? "Incomplete upload" : "Incomplete transfer"} · {item.host || "This PC"}</strong>
    <dl>
      {item.original && (item.original !== item.location || item.sourceHost !== item.host) &&
        <><dt>Item</dt><dd>{item.sourceHost && item.sourceHost !== item.host ? `${item.sourceHost}:` : ""}{item.original}</dd></>}
      <dt>{upload ? "Partial copy" : item.atOriginal ? "Check original" : "Check location"}</dt><dd>{item.location}</dd>
    </dl>
    {item.partialDeletionRisk && <p>Some original contents may already have been deleted.</p>}
    <p>{!canRetry ? "Acknowledging keeps the remaining files."
      : item.host && !profile ? `No saved host uses ${item.host}. Add it again in Remote hosts to retry, or acknowledge to keep the remaining files.`
      : upload ? "The original was not changed. The partial copy is removed the next time this host connects."
      : "Recovery retries on reconnect, even after acknowledgement."}</p>
    <div className="recovery-actions">
      {canRetry && !session && profile && <button type="button" className="btn ghost"
        disabled={!!busy || connection?.status === "connecting"} onClick={() => void act("connect")}>
        {busy === "connect" || connection?.status === "connecting" ? "Connecting…" : `Connect to ${profile.name}`}
      </button>}
      {canRetry && session && <button type="button" className="btn ghost" disabled={!!busy} onClick={() => void act("retry")}>
        {upload ? (busy === "retry" ? "Removing…" : "Remove partial copy") : busy === "retry" ? "Checking…" : "Retry host recovery"}
      </button>}
      {item.actions.includes("acknowledge") && <button type="button" className="btn ghost" disabled={!!busy} onClick={() => void act("acknowledge")}>
        {busy === "acknowledge" ? "Saving…" : "Acknowledge"}
      </button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </article>;
}

export function RecoveryDetails() {
  const { details, error } = useRecovery();
  if (!details.length && !error) return null;
  return <section className="recovery-details" aria-label="SFTP recovery">
    <h3>SFTP recovery</h3>
    {error && <p role="alert">{error} <button className="btn ghost" onClick={() => void refreshRecovery()}>Retry</button></p>}
    {details.map(item => <RecoveryItem key={item.kind + item.id} item={item} />)}
  </section>;
}
