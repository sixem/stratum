// Local copies remain available without a remote connection.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { toMessage } from "@/lib/fsUtils";
import { usePromptStore } from "@/modules/promptStore";
import "./localCopies.scss";

type Copy = {
  id: string;
  filename: string;
  localPath: string;
  modifiedMs: number | null;
  source: { profileId: string; host: string; path: string } | null;
};
type Source = { profileId: string; host: string; path: string };

function LocalCopies({ source }: { source?: Source }) {
  const [copies, setCopies] = useState<Copy[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void invoke<Copy[]>("remote_local_copies").then(result => {
      if (active) setCopies(source ? result.filter(copy => copy.source?.profileId === source.profileId && copy.source.host === source.host && copy.source.path === source.path) : result);
    }).catch(cause => { if (active) setError(toMessage(cause, "Could not load local copies.")); });
    return () => { active = false; };
  }, [source]);

  return <div className="local-copies">
    <p>Edited copies are kept. Unchanged copies are removed after seven days.</p>
    {error && <p role="alert">{error}</p>}
    {!copies && !error && <p role="status">Loading…</p>}
    {copies?.length === 0 && <p>No local copies found.</p>}
    {source && <p>Older copies without a recorded source are available in Settings under Remote folders.</p>}
    {copies && copies.length > 0 && <ul>
      {copies.map(copy => <li key={copy.id}>
        <div>
          <strong>{copy.filename}</strong>
          <span>{copy.source ? `${copy.source.host}:${copy.source.path}` : "Original location unavailable"}</span>
          {copy.modifiedMs !== null && <span>Modified {new Date(copy.modifiedMs).toLocaleString()}</span>}
        </div>
        <button type="button" className="btn ghost" onClick={() => {
          setError("");
          void revealItemInDir(copy.localPath).catch(cause => setError(toMessage(cause, "Could not show local copy.")));
        }}>Show in folder</button>
      </li>)}
    </ul>}
  </div>;
}

export function showLocalCopies(source?: Source) {
  usePromptStore.getState().showPrompt({
    title: "Local copies", content: <LocalCopies source={source} />,
    confirmLabel: "Close", cancelLabel: null, aboveOverlays: true, queued: true,
  });
}
