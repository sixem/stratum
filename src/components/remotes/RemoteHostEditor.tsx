// A host is saved after SFTP authenticates and the starting folder is readable.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toMessage } from "@/lib/fsUtils";
import { verifyRemote, saveRemote, type RemoteProfile } from "@/modules/remoteHosts";

type Props = {
  profile?: RemoteProfile;
  onClose: () => void;
};

export function RemoteHostEditor({ profile, onClose }: Props) {
  const [id] = useState(() => profile?.id ?? crypto.randomUUID());
  const [destination, setDestination] = useState(profile?.destination ?? "");
  const [name, setName] = useState(profile?.name ?? "");
  const [startPath, setStartPath] = useState(profile?.startPath ?? "");
  const [error, setError] = useState("");
  const [testing, setTesting] = useState<"verify" | "save" | null>(null);
  const verification = useRef<AbortController | null>(null);
  const [verified, setVerified] = useState<string | null>(profile ? JSON.stringify([profile.destination, profile.startPath]) : null);
  const signature = JSON.stringify([destination.trim(), startPath]);
  const draft = { id, destination: destination.trim(), name: name.trim() || destination.trim(), startPath };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; verification.current?.abort(); };
  }, []);
  const verify = async () => {
    const controller = new AbortController();
    verification.current = controller;
    setTesting("verify");
    setVerified(null);
    setError("");
    try {
      await verifyRemote(draft, controller.signal);
      if (mounted.current) setVerified(signature);
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted) setError(toMessage(failure, "Could not verify the host."));
    } finally {
      if (verification.current === controller) verification.current = null;
      if (mounted.current) setTesting(null);
    }
  };
  // Cancel stops a running verification instead of waiting for SSH to time out.
  const cancel = () => {
    if (verification.current) {
      verification.current.abort();
      return;
    }
    onClose();
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (testing || verified !== signature || !destination.trim()) return;
    setError("");
    setTesting("save");
    try {
      await saveRemote(draft);
      if (mounted.current) onClose();
    } catch (failure) {
      if (mounted.current) setError(toMessage(failure, "Could not save the host."));
    } finally {
      if (mounted.current) setTesting(null);
    }
  };
  return <form className="remote-editor" onSubmit={save}>
    <p className="remote-placeholder">SFTP uses Windows OpenSSH, including your SSH config, keys and agent. Connect once in Windows Terminal to verify the host fingerprint before using it here.</p>
    <label>SSH destination
      <input autoFocus={!profile} autoCapitalize="off" autoComplete="off" spellCheck={false} required
        maxLength={255} disabled={Boolean(testing)}
        value={destination} placeholder="user@server or SSH alias" onChange={event => setDestination(event.target.value)} />
    </label>
    <label>Display name <small>(optional)</small>
      <input autoFocus={Boolean(profile)} autoComplete="off" maxLength={80} disabled={Boolean(testing)}
        value={name} placeholder={destination.trim()} onChange={event => setName(event.target.value)} />
    </label>
    <label>Starting folder <small>(optional)</small>
      <input autoComplete="off" spellCheck={false} maxLength={4096} disabled={Boolean(testing)}
        value={startPath} placeholder="Remote home folder" onChange={event => setStartPath(event.target.value)} />
    </label>
    {profile && profile.destination !== destination.trim() && <p className="remote-placeholder">Tabs using this host will connect to the new destination.</p>}
    {error && <p role="alert" className="remote-error">{error}</p>}
    <div className="remote-editor-actions">
      <button className="btn ghost" type="button" disabled={testing === "save"} onClick={cancel}>
        {testing === "verify" ? "Stop" : "Cancel"}
      </button>
      <button className="btn ghost" type="button" disabled={Boolean(testing) || !destination.trim()} onClick={verify}>
        {testing === "verify" ? "Verifying…" : verified === signature ? "Verified" : "Verify"}
      </button>
      <button className="btn" type="submit" disabled={Boolean(testing) || verified !== signature}>
        {testing === "save" ? "Saving…" : "Save"}
      </button>
    </div>
  </form>;
}
