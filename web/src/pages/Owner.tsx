import { useEffect, useState } from 'react';
import { Stat } from '../components/ui';
import { feeOf, fmt, useStore } from '../lib/state';
import { CONTRACT_ID, explorerContract } from '../lib/config';
import { toCsv } from '../lib/csv';
const rows = [
  { id: 1, title: 'Proof campaign (failed)', status: 'Failed', raised: 0.3, buyers: 3, units: 3, fee: 0, released: 0, refunded: 0.3 },
  { id: 2, title: 'Proof campaign (completed)', status: 'Completed', raised: 0.55, buyers: 3, units: 4, fee: 0.01375, released: 0.53625, refunded: 0 },
  { id: 3, title: 'Proof campaign (disputed)', status: 'Resolved', raised: 0.4, buyers: 2, units: 4, fee: 0.01, released: 0.39, refunded: 0 },
];
export default function Owner() {
  const { c, say } = useStore();
  const [health, setHealth] = useState('Checking contract TTL…');
  useEffect(() => {
    import('../lib/stellar').then((m) => m.contractHealth()).then((h) => setHealth(`Instance live until ledger ${fmt(h.liveUntilLedger)} · latest ${fmt(h.latestLedger)} · keeper extends before expiry`))
      .catch(() => setHealth('Contract health check unavailable right now. No data was changed.'));
  }, []);
  const exportReport = () => {
    const csv = [['id','title','status','raised_xlm','buyers','units','fee_xlm','released_xlm','refunded_xlm'],
      ...rows.map((r) => [r.id, r.title, r.status, r.raised, r.buyers, r.units, r.fee, r.released, r.refunded])];
    const csvText = toCsv(csv);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csvText], { type: 'text/csv' }));
    a.download = 'vavia-owner-report.csv'; a.click(); URL.revokeObjectURL(a.href);
    say('Owner report exported. Public money data only, no personal data.');
  };
  return (<section className="section">
    <p className="eyebrow">Owner console · read-only</p><h1 className="page-title">See everything public. Touch nothing.</h1>
    <p className="muted">This console cannot move funds or edit campaigns, and it does not display buyer phone numbers, surveys, or tracking. Buyer wallet addresses and amounts are public on Stellar. There is no admin function in the contract.</p>
    <div className="stats">
      <Stat label="Campaigns" value={String(rows.length + 1)} />
      <Stat label="Demo raised" value={`${fmt(c.raised)} XLM`} />
      <Stat label="Fee accrued (demo)" value={`${fmt(feeOf(c.raised))} XLM`} />
      <Stat label="Fee paid (demo)" value={`${fmt(c.feePaid)} XLM`} />
      <Stat label="Released (demo)" value={`${fmt(c.productionPaid + c.finalPaid)} XLM`} />
      <Stat label="Refunded (demo)" value={`${fmt(c.refunded)} XLM`} />
      <Stat label="Dispute queue" value={c.phase === 'disputed' ? '1 open' : '0 open'} />
      <Stat label="MCP / CLI" value="24 tools · read-only default" />
    </div>
    <div className="panel">
      <h3>Proof campaigns on testnet (not a live index)</h3>
      <p className="muted">Rows below are the recorded testnet proof campaigns plus the browser demo. A production owner index reads every public campaign from chain events; this page never invents live totals.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>ID</th><th>Campaign</th><th>Status</th><th>Raised</th><th>Buyers</th><th>Units</th><th>Fee</th><th>Released</th><th>Refunded</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{r.id}</td><td>{r.title}</td><td>{r.status}</td><td>{r.raised} XLM</td><td>{r.buyers}</td><td>{r.units}</td><td>{r.fee} XLM</td><td>{r.released} XLM</td><td>{r.refunded} XLM</td></tr>)}</tbody>
      </table></div>
      <div className="btn-row">
        <button className="btn btn-primary" onClick={exportReport}>Export owner report</button>
        <a className="btn" href={explorerContract} target="_blank" rel="noreferrer">Contract on explorer</a>
      </div>
      <p className="muted">Contract {CONTRACT_ID}</p>
      <p className="muted">Health: {health}</p>
    </div>
    <div className="split">
      <div className="panel"><h3>Data boundaries</h3>
        <div className="row"><span>Public</span><strong>Targets, raised, status, fees, releases</strong></div>
        <div className="row"><span>Seller only</span><strong>Order surveys for fulfillment</strong></div>
        <div className="row"><span>Buyer only</span><strong>Own receipt and tracking</strong></div>
        <div className="row"><span>Owner</span><strong>Public aggregates, read-only</strong></div>
      </div>
      <div className="panel"><h3>Never here</h3>
        <p className="muted">No buyer names, addresses, phone numbers, survey contents, or tracking numbers. No fund movement, no campaign edits, no private keys.</p>
      </div>
    </div>
  </section>);
}
