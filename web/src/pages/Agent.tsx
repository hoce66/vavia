import { useState } from 'react';
import { Note, PageHead, Stat } from '../components/ui';

const tools: Array<[string, string]> = [
  ['Check campaign', 'Reads public progress, target, deadline, and stage.'],
  ['Prepare a preorder', 'Drafts the campaign details for a human to review.'],
  ['Prepare joining', 'Prepares the join step. The buyer still signs in Varial.'],
  ['Prepare a refund', 'Prepares a refund claim when the campaign failed or was cancelled.'],
  ['Prepare production release', 'Prepares the seller release after the target and deadline.'],
  ['Prepare shipping update', 'Prepares a public shipping update without private tracking.'],
  ['Prepare receipt confirmation', 'Prepares the buyer confirmation after delivery.'],
  ['Prepare final release', 'Prepares the last release after the review window.'],
  ['Prepare a dispute', 'Prepares a dispute over money still locked.'],
  ['Prepare dispute decision', 'Prepares the referee decision for human signing.'],
  ['Prepare dispute share claim', 'Prepares a buyer claim after a dispute decision.'],
  ['Prepare cancellation', 'Prepares seller cancellation before the target is met.'],
  ['Campaign summary', 'Summarizes public campaign totals.'],
  ['Receipt summary', 'Shows public receipt facts, never a home address.'],
  ['Export order totals', 'Exports variant counts only, no names or addresses.'],
  ['Prepare a transaction', 'Builds an unsigned transaction for review.'],
  ['Address survey status', 'Checks whether the encrypted survey exists, without reading it.'],
  ['Campaign update', 'Prepares a public production update.'],
  ['Private tracking status', 'Checks shipping status without exposing the tracking number.'],
  ['Cancel an order', 'Prepares buyer cancellation before the target is met.'],
  ['Close a failed campaign', 'Prepares closing after the deadline when the target missed.'],
  ['Dispute timeout', 'Checks the dispute waiting period.'],
  ['Shipping timeout', 'Checks the shipping waiting period.'],
  ['Keep campaign data alive', 'Prepares storage upkeep so campaign records do not expire.'],
];

export default function Agent() {
  const [out, setOut] = useState('Pick an assistant action. It can read public facts and prepare steps. A human signs every money action.');
  return (<section className="section dash-page">
    <PageHead eyebrow="Assistant tools" title="Assistant prepares. Humans sign." sub="Pick an action to see what it may do." />
    <div className="stats">
      <Stat label="Default" value="Read public facts" /><Stat label="Private keys" value="Never held here" />
      <Stat label="Signing" value="Human wallet only" /><Stat label="Actions" value="24" />
    </div>
    <div className="split">
      <div className="panel"><h3>Assistant actions</h3><div className="tool-grid">
        {tools.map(([label, detail]) => <button key={label} className="tool" onClick={() => setOut(`${label}\n${detail}\nPrivate data: none shown.\nSigning: a human reviews and signs in Varial.`)}>{label}</button>)}
      </div></div>
      <div className="panel"><h3>What happens</h3><pre className="terminal">{out}</pre>
      <Note>The assistant cannot move money or read buyer addresses. It prepares, the wallet owner decides.</Note></div>
    </div>
  </section>);
}
