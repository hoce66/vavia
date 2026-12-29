import { useEffect, useState } from 'react';
import { BackendRequired, LivePanel, Stat } from '../components/ui';
import { apiGet, apiPost } from '../lib/api';
import { encryptSurveyForSeller, makePickupCode } from '../lib/crypto';
import { fmt, useStore } from '../lib/state';

export default function Buyer() {
  const { c, backendToken, backendStatus, orders, loadOrders, say } = useStore();
  const [orderId, setOrderId] = useState('');
  const [mode, setMode] = useState<'delivery' | 'pickup'>('delivery');
  const [pickupCode, setPickupCode] = useState('');
  const [tracking, setTracking] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', address: '', city: '', postcode: '', country: '' });
  const set = (k: string, v: string) => setForm((p) => ({ ...p, [k]: v }));
  useEffect(() => { if (backendToken) loadOrders().catch(() => undefined); }, [backendToken, loadOrders]);
  useEffect(() => { if (!orderId && orders[0]) setOrderId(orders[0].id); }, [orders, orderId]);
  if (backendStatus !== 'ready' || !backendToken || !c) return (
    <section className="section"><p className="eyebrow">Buyer</p><h1 className="page-title">Your orders</h1><p className="page-sub">Preorders you backed, with delivery and receipts in one place.</p><BackendRequired title="No orders yet" /></section>
  );
  const order = orders.find((o) => o.id === orderId);
  const context = `vavia-order:${orderId}:campaign:${c.id}`;
  return (
    <section className="section">
      <p className="eyebrow">Buyer</p><h1 className="page-title">Your orders</h1><p className="page-sub">Preorders you backed, with delivery and receipts in one place.</p>
      <div className="split">
        <div className="panel">
          <div className="stats">
            <Stat label="Orders" value={String(orders.length)} />
            <Stat label="Campaign units" value={`${c.units} / ${c.softUnits}`} />
            <Stat label="Locked" value={`${fmt(c.raised)} XLM`} />
            <Stat label="Phase" value={c.phase} />
          </div>
          <label>Your order
            <select value={orderId} onChange={(e) => setOrderId(e.target.value)}>
              <option value="">Select an order</option>
              {orders.map((o) => <option key={o.id} value={o.id}>{o.title}, {o.qty}, {o.receipt}</option>)}
            </select>
          </label>
          {order && <p className="receipt">Receipt {order.receipt}, {fmt(order.amount_stroops / 10_000_000)} XLM</p>}
          {tracking && <p className="receipt">Your private tracking: {tracking}</p>}
          <div className="btn-row">
            <button className="btn" disabled={!orderId} onClick={async () => {
              try { const r = await apiGet(`/tracking?order_id=${encodeURIComponent(orderId)}`, backendToken); setTracking(`${r.carrier}, ${r.data}`); }
              catch (e) { say(e instanceof Error ? e.message : 'Tracking unavailable.'); }
            }}>Read private tracking</button>
            <button className="btn btn-primary" disabled={!orderId} onClick={async () => {
              try {
                const r = await apiPost('/orders/received', backendToken, { order_id: orderId });
                say(`Receipt recorded. Address and tracking delete automatically after the dispute window ends on ${new Date(r.delete_after_dispute_deadline * 1000).toLocaleDateString()}.`);
                await loadOrders();
              } catch (e) { say(e instanceof Error ? e.message : 'Could not record receipt.'); }
            }}>Confirm received</button>
            <button className="btn" disabled={!orderId} onClick={async () => {
              try { await apiPost('/disputes', backendToken, { order_id: orderId }); say('Dispute opened. Private data stays encrypted until the arbiter resolves it.'); }
              catch (e) { say(e instanceof Error ? e.message : 'Could not open dispute.'); }
            }}>Open dispute</button>
          </div>
          <p className="muted">Refund, release, and dispute money actions are signed in the live panel below. Vavia never moves your funds.</p>
        </div>
        <form className="panel" onSubmit={async (e) => {
          e.preventDefault();
          if (!orderId) { say('Pick one of your orders first.'); return; }
          try {
            const sellerKey = await apiGet(`/public/campaigns/${c.id}/seller-key`);
            const code = mode === 'pickup' ? makePickupCode() : '';
            const payload = mode === 'pickup'
              ? { mode, pickup_code: code, name: form.name }
              : { mode, ...form };
            const encrypted = await encryptSurveyForSeller(payload, sellerKey.public_key, sellerKey.fingerprint, context, mode, code);
            await apiPost('/survey', backendToken, { order_id: orderId, encrypted });
            setPickupCode(code);
            setForm({ name: '', phone: '', address: '', city: '', postcode: '', country: '' });
            say(mode === 'pickup' ? 'Pickup code encrypted for the seller. Save the code shown now.' : 'Address encrypted in your browser for the seller only. Only the encrypted copy is stored.');
          } catch (err) { say(err instanceof Error ? err.message : 'Could not save encrypted survey.'); }
        }}>
          <h3>Private fulfillment</h3>
          <p className="muted">Delivery address is encrypted in this browser for the seller only. Vavia owner and support cannot read it. Only the encrypted copy is stored. Or choose pickup and skip your home address.</p>
          <div className="btn-row" role="group" aria-label="Fulfillment mode">
            <button type="button" className={`btn ${mode === 'delivery' ? 'btn-primary' : ''}`} onClick={() => setMode('delivery')}>Delivery</button>
            <button type="button" className={`btn ${mode === 'pickup' ? 'btn-primary' : ''}`} onClick={() => setMode('pickup')}>Pickup code</button>
          </div>
          <div className="form-grid">
            <label>Name<input autoComplete="name" value={form.name} onChange={(e) => set('name', e.target.value)} required /></label>
            {mode === 'delivery' && <>
              <label>Phone<input autoComplete="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} required /></label>
              <label className="wide">Address<input autoComplete="street-address" value={form.address} onChange={(e) => set('address', e.target.value)} required /></label>
              <label>City<input value={form.city} onChange={(e) => set('city', e.target.value)} required /></label>
              <label>Postcode<input value={form.postcode} onChange={(e) => set('postcode', e.target.value)} required /></label>
              <label>Country<input value={form.country} onChange={(e) => set('country', e.target.value)} required /></label>
            </>}
          </div>
          {pickupCode && <p className="receipt">Your pickup code: <strong>{pickupCode}</strong>. It is shown once here and encrypted for the seller.</p>}
          <button className="btn btn-primary btn-wide" type="submit" disabled={!orderId}>{mode === 'pickup' ? 'Encrypt pickup code for seller' : 'Encrypt address for seller'}</button>
          <p className="muted">Deleted automatically after receipt and the dispute window, or when a dispute is resolved. Only anonymous campaign aggregate proof remains.</p>
        </form>
      </div>
      <LivePanel />
    </section>
  );
}
