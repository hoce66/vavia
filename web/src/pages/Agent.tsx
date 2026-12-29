import { useState } from 'react';
import { Note, PageHead, Stat } from '../components/ui';
const tools = ['vavia_preorder_status','vavia_preorder_create','vavia_preorder_contribute','vavia_preorder_refund','vavia_preorder_release_production','vavia_preorder_ship','vavia_preorder_confirm','vavia_preorder_release_final','vavia_preorder_dispute','vavia_preorder_resolve','vavia_preorder_claim_dispute_share','vavia_preorder_cancel','vavia_preorder_dashboard','vavia_preorder_receipt','vavia_preorder_export_orders','vavia_preorder_prepare','vavia_preorder_survey','vavia_preorder_update','vavia_preorder_ship_buyer','vavia_preorder_cancel_contribution','vavia_preorder_finalize_failed','vavia_preorder_dispute_timeout','vavia_preorder_ship_timeout','vavia_preorder_extend_ttl'];
export default function Agent() {
  const [out, setOut] = useState('Pick a tool. MCP starts read-only: signing tools refuse until the operator opts in.');
  return (<section className="section dash-page">
    <PageHead eyebrow="Agent / MCP" title="Agents prepare. Humans sign." sub="Pick a tool to see what it may do." />
    <div className="stats">
      <Stat label="Mode" value="Read-only by default" /><Stat label="Private keys" value="Operator files only" />
      <Stat label="Signing" value="Opt-in + caps" /><Stat label="Tools" value="24" />
    </div>
    <div className="split">
      <div className="panel"><h3>Tools</h3><div className="tool-grid">
        {tools.map((t) => <button key={t} className="tool" onClick={() => setOut(`${t}\nstatus: ready\nprivate data: none returned\nsigning: refused unless operator sets VAVIA_MCP_ALLOW_SIGNING=1`)}>{t.replace('vavia_preorder_', '')}</button>)}
      </div></div>
      <div className="panel"><h3>Output</h3><pre className="terminal">{out}</pre>
      <Note>Signing is off by default. Operators opt in with caps and a campaign allowlist. Agents never read addresses.</Note></div>
    </div>
  </section>);
}
