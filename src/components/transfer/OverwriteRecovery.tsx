// Show the original filename alongside either version left by an interrupted overwrite.
import { acknowledgeOverwrite, refreshOverwrites, useOverwriteRecovery } from "@/modules/overwriteRecovery";

export function OverwriteRecovery() {
  const { notices, error } = useOverwriteRecovery();
  if (!notices.length && !error) return null;
  return <section className="recovery-details" aria-label="Local overwrite recovery">
    <h3>Interrupted overwrites</h3>
    {error && <p role="alert">{error} <button type="button" className="btn ghost" onClick={() => void refreshOverwrites()}>Retry</button></p>}
    {notices.map(item => <article className="recovery-item" key={item.id}>
      <dl>
        <dt>{item.conversionOutput ? "Original path" : "Destination"}</dt><dd>{item.destination}</dd>
        {item.conversionOutput && item.conversionOutput !== item.destination && <><dt>Output</dt><dd>{item.conversionOutput}</dd></>}
        {item.previous && <><dt>Previous item</dt><dd>{item.previous}</dd></>}
        {item.incoming && <><dt>Incoming item</dt><dd>{item.incoming}</dd></>}
      </dl>
      <p>{item.message}</p>
      <div className="recovery-actions">
        {item.previous && <button type="button" className="btn ghost" onClick={() => void refreshOverwrites()}>Retry recovery</button>}
        <button type="button" className="btn ghost" onClick={() => void acknowledgeOverwrite(item.id)}>Acknowledge</button>
      </div>
    </article>)}
  </section>;
}
