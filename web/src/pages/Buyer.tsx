import { useState } from 'react';
import { Mascot, Stat } from '../components/ui';
import { fmt, useStore } from '../lib/state';
import { safeHttps } from '../lib/csv';
export default function Buyer() {
  const { c, confirm, autoRelease, dispute, resolve, refund, saveSurvey } = useStore();
  const [form, setForm] = useState({ name: '', phone: '', address: '', city: '', postcode: '', country: '' });
  const set = (k: string, v: string) => setForm((p) => ({ ...p, [k]: v }));
  return (<section className="section">
    <p className="eyebrow">Buyer order · demo</p><h1 className="page-title">Your preorder.</h1>
    <div className="split">
      <div className="panel">
        <div className="stats">
          <Stat label="Your pieces" value={String(c.mineQty)} /><Stat label="Your locked" value={`${fmt(c.mine)} XLM`} />
          <Stat label="Phase" value={c.phase} /><Stat label="Receipt" value={c.receipt ? 'Issued' : 'None yet'} />
        </div>
        {c.receipt && <p className="receipt">{c.receipt}</p>}
        {c.update && <p className="muted">Update: {c.update}</p>}
        {c.tracking && <p className="receipt">Your tracking, private to you: {c.courier} · {c.tracking}{safeHttps(c.trackingUrl) ? <> · <a href={safeHttps(c.trackingUrl)} target="_blank" rel="noreferrer">Track with carrier</a></> : null}</p>}
        <div className="btn-row">
          <button className="btn btn-primary" onClick={confirm}>Confirm receipt</button>
          <button className="btn" onClick={autoRelease}>Simulate review expiry</button>
          <button className="btn" onClick={refund}>Claim 100% refund</button>
          <button className="btn" onClick={dispute}>Dispute remainder</button>
          <button className="btn" onClick={resolve}>Arbiter resolves</button>
        </div>
      </div>
      <form className="panel" onSubmit={(e) => { e.preventDefault(); saveSurvey(); }}>
        <div className="survey-head"><Mascot pose="parcel" className="mini" /><div><h3>Address survey</h3><p className="muted">Private and off-chain. Demo only: stays in this tab, never sent, never on-chain.</p></div></div>
        <div className="form-grid">
          <label>Name<input autoComplete="name" value={form.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label>Phone<input autoComplete="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} /></label>
          <label className="wide">Address<input autoComplete="street-address" value={form.address} onChange={(e) => set('address', e.target.value)} /></label>
          <label>City<input value={form.city} onChange={(e) => set('city', e.target.value)} /></label>
          <label>Postcode<input value={form.postcode} onChange={(e) => set('postcode', e.target.value)} /></label>
          <label>Country<input value={form.country} onChange={(e) => set('country', e.target.value)} /></label>
        </div>
        <button className="btn btn-primary btn-wide" type="submit">{c.surveySaved ? 'Survey saved locally' : 'Save survey locally'}</button>
        <p className="muted">Production: encrypted in transit and at rest, seller-only access, deleted after fulfillment. Only a fingerprint goes on-chain.</p>
      </form>
    </div>
  </section>);
}
