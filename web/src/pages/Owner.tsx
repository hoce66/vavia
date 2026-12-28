import { useEffect, useState } from 'react';
import { BackendRequired, Stat } from '../components/ui';
import { apiGet } from '../lib/api';
import { fmt, useStore } from '../lib/state';
import { CONTRACT_ID, explorerContract } from '../lib/config';
import { toCsv } from '../lib/csv';

type Row = { campaign_id:number; title:string; phase:string; raised_stroops:number; buyers:number; units:number; fee_paid_stroops:number; production_paid_stroops:number; final_paid_stroops:number; refunded_stroops:number };
export default function Owner() {
  const { backendToken, backendStatus, say } = useStore();
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState<{campaigns:number;orders:number;tickets_open:number}|null>(null);
  const [health, setHealth] = useState('Checking contract TTL…');
  const [error, setError] = useState('');
  useEffect(() => {
    import('../lib/stellar').then((m) => m.contractHealth()).then((h) => setHealth(`Instance live until ledger ${fmt(h.liveUntilLedger)} · latest ${fmt(h.latestLedger)}`))
      .catch(() => setHealth('Contract health check unavailable right now.'));
  }, []);
  useEffect(() => {
    if (!backendToken) return;
    Promise.all([apiGet('/owner/summary', backendToken), apiGet('/owner/campaigns', backendToken)])
      .then(([s, c]) => { setSummary(s); setRows(c.campaigns || []); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Owner backend data unavailable.'));
  }, [backendToken]);
  if (backendStatus !== 'ready' || !backendToken) return (
    <section className="section"><p className="eyebrow">Owner console</p><h1 className="page-title">See public aggregates. Touch nothing.</h1><BackendRequired title="Owner backend login required" /></section>
  );
  const xlm = (v:number) => fmt(v / 10_000_000);
  const exportReport = () => {
    const csv = [['id','title','status','raised_xlm','buyers','units','fee_paid_xlm','released_xlm','refunded_xlm'],
      ...rows.map((r) => [r.campaign_id,r.title,r.phase,r.raised_stroops/10_000_000,r.buyers,r.units,r.fee_paid_stroops/10_000_000,(r.production_paid_stroops+r.final_paid_stroops)/10_000_000,r.refunded_stroops/10_000_000])];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([toCsv(csv)], { type: 'text/csv' }));
    a.download = 'vavia-owner-aggregate.csv'; a.click(); URL.revokeObjectURL(a.href);
    say('Owner aggregate exported. No personal data.');
  };
  return (
    <section className="section">
      <p className="eyebrow">Owner console · read-only · backend database</p>
      <h1 className="page-title">See everything public. Touch nothing.</h1>
      <p className="muted">Owner cannot move funds, edit campaigns, or read buyer names, addresses, phone numbers, surveys, pickup codes, or tracking. Survey ciphertext is seller-browser only.</p>
      {error && <p className="warn-box">{error}</p>}
      <div className="stats">
        <Stat label="Campaigns" value={String(summary?.campaigns ?? rows.length)} />
        <Stat label="Orders" value={String(summary?.orders ?? 0)} />
        <Stat label="Open tickets" value={String(summary?.tickets_open ?? 0)} />
        <Stat label="Private data" value="Not available to owner" />
      </div>
      <div className="panel">
        <h3>Backend campaign aggregates</h3>
        <div className="table-wrap"><table>
          <thead><tr><th>ID</th><th>Campaign</th><th>Status</th><th>Raised</th><th>Buyers</th><th>Units</th><th>Fee paid</th><th>Released</th><th>Refunded</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.campaign_id}><td>{r.campaign_id}</td><td>{r.title}</td><td>{r.phase}</td><td>{xlm(r.raised_stroops)} XLM</td><td>{r.buyers}</td><td>{r.units}</td><td>{xlm(r.fee_paid_stroops)} XLM</td><td>{xlm(r.production_paid_stroops+r.final_paid_stroops)} XLM</td><td>{xlm(r.refunded_stroops)} XLM</td></tr>)}</tbody>
        </table></div>
        <div className="btn-row">
          <button className="btn btn-primary" onClick={exportReport}>Export aggregate report</button>
          <a className="btn" href={explorerContract} target="_blank" rel="noreferrer">Contract on explorer</a>
        </div>
        <p className="muted">Contract {CONTRACT_ID}</p>
        <p className="muted">Health: {health}</p>
        <p className="muted">After receipt and dispute window, private rows are deleted. Anonymous aggregate proof keeps buyer count, volume, transaction hashes, and timestamp only.</p>
      </div>
    </section>
  );
}
