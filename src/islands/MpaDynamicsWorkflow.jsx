import { checkDocuments } from '../../js/harness/mpa-history.js';

// PageSim owns this read-only report. The workbench document is never its host.
export default function MpaDynamicsWorkflow({ documents }) {
  if (!documents) return <p role="status">Waiting for the browser to reload the workbench…</p>;
  let layout;
  try {
    layout = checkDocuments(documents);
  } catch {
    return <p role="alert">The document changed during recovery. Inspect the history trace.</p>;
  }
  return (
    <section aria-label="Workbench history" data-layout-ref={layout}>
      <h2>Workbench history</h2>
      <ol>
        <li>Opened the saved panel</li>
        <li>Restored the same document from the back-forward cache</li>
        <li>Rebuilt the panel in a new document</li>
      </ol>
      <p role="status">Focus and layout restored</p>
      <details>
        <summary>Saved layout</summary>
        <samp>{layout.split(/(.{16})/).filter(Boolean).map((part, i) =>
          <span key={i}>{part}<wbr /></span>)}</samp>
      </details>
    </section>
  );
}
