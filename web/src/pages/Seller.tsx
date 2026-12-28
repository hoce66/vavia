import { useState } from 'react';
import { Stat } from '../components/ui';
import { feeOf, fmt, productionOf, useStore } from '../lib/state';
import { safeHttps, toCsv } from '../lib/csv';
export default function Seller() {
  const { c, releaseProduction, ship, postUpdate, say } = useStore();
  const [courier, setCourier] = useState('Global Post');
  const [tracking, setTracking] = useState('');
  const [url, setUrl] = useState('');
  const [update, setUpdate] = useState('Production started: materials ordered.');
  const exportCsv = () => {
    const rows = [['variant', 'price_xlm', 'claimed', 'quota'], ...c.variants.map((v) => [v.name, v.price, v.claimed, v.quota])];
    const blob = new Blob([toCsv(rows)], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'vavia-orders.csv'; a.click();
    URL.revokeObjectURL(a.href); say('Orders exported. No addresses or tracking numbers in the CSV.');
  };
  return (<section className="section">
    <p className="eyebrow">Seller dashboard · demo</p><h1 className="page-title">{c.title}</h1>
    <div className="stats">
      <Stat label="Phase" value={c.phase} /><Stat label="Raised" value={`${fmt(c.raised)} XLM`} />
      <Stat label="Units" value={`${c.units} / ${c.softUnits} soft`} /><Stat label="Buyers" value={String(c.buyers)} />
      <Stat label="Fee if funded" value={`${fmt(feeOf(c.raised))} XLM`} /><Stat label="Production" value={`${fmt(productionOf(c.raised))} XLM`} />
      <Stat label="Locked remainder" value={`${fmt(Math.max(0, c.raised - c.feePaid - c.productionPaid - c.finalPaid))} XLM`} />
      <Stat label="Ships by" value={c.shipsBy} />
    </div>
    <div className="split">
      <div className="panel">
        <h3>Orders by variant</h3>
        {c.variants.map((v) => <div className="row" key={v.name}><span>{v.name}</span><span>{v.claimed} / {v.quota}</span><strong>{v.price} XLM</strong></div>)}
        <div className="btn-row">
          <button className="btn btn-primary" onClick={releaseProduction}>Release production</button>
          <button className="btn" onClick={exportCsv}>Export orders CSV</button>
        </div>
        <p className="muted">CSV carries variant counts only. Names, addresses, phone numbers, and tracking never enter public exports.</p>
      </div>
      <div className="panel">
        <h3>Production update</h3>
        <label>Update<textarea value={update} onChange={(e) => setUpdate(e.target.value)} rows={2} /></label>
        <button className="btn" onClick={() => postUpdate(update)}>Post update</button>
        <h3>Private tracking</h3>
        <div className="form-grid">
          <label>Carrier<input value={courier} onChange={(e) => setCourier(e.target.value)} /></label>
          <label>Tracking number<input value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="Any carrier" /></label>
          <label>Tracking link (optional)<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" /></label>
        </div>
        <button className="btn btn-primary" onClick={() => { if (url && !safeHttps(url)) { say('Tracking link must start with https://'); return; } ship(courier, tracking || 'TRK-DEMO-1', safeHttps(url)); }}>Mark shipped, send tracking privately</button>
        <p className="muted">Only the buyer who owns the order sees their tracking. Public record: shipped status and a fingerprint.</p>
      </div>
    </div>
  </section>);
}
