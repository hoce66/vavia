import { useEffect, useState } from 'react';
import { BackButton, BackendRequired, CampaignGallery, LivePanel, Note, PreorderTicket, PageHead, Stat, go, productFallback } from '../components/ui';
import { apiGet, apiPost } from '../lib/api';
import { encryptSurveyForSeller, makePickupCode } from '../lib/crypto';
import { fmt, useStore } from '../lib/state';

export default function Buyer() {
  const { campaigns, backendToken, backendStatus, orders, loadOrders, say, profile } = useStore();
  const [orderId, setOrderId] = useState('');
  const [mode, setMode] = useState<'delivery' | 'pickup'>('delivery');
  const [pickupCode, setPickupCode] = useState('');
  const [tracking, setTracking] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', address: '', city: '', postcode: '', country: '' });
  const set = (k: string, v: string) => setForm((p) => ({ ...p, [k]: v }));
  useEffect(() => { if (backendToken) loadOrders().catch(() => undefined); }, [backendToken, loadOrders]);
  useEffect(() => {
    setMode('delivery'); setPickupCode(''); setTracking('');
    setForm({ name: '', phone: '', address: '', city: '', postcode: '', country: '' });
  }, [orderId]);
  if (backendStatus !== 'ready' || !backendToken) return (
    <section className="section dash-page"><PageHead eyebrow="My orders" title="Your orders" sub="Delivery, refunds, and receipts." /><BackendRequired title="Connect to see your orders" /></section>
  );
  if (!orderId) return (
    <section className="section dash-page">
      <PageHead eyebrow="My orders" title="Your orders" sub="Pick one for delivery, tracking, and refunds." />
      {orders.length ? (
        <div className="order-list">{orders.map((o) => (
          <button type="button" className="order-card" key={o.id} onClick={() => setOrderId(o.id)}>
            <span className="order-thumb" aria-hidden="true">{(() => { const oc = campaigns.find((x) => x.id === o.campaign_id); const src = oc?.images[0] || productFallback(o.title); return <img src={src} alt="" />; })()}</span>
            <span className="order-card-main"><strong>{o.title}</strong><small>Receipt {o.receipt}</small></span>
            <span className="order-card-meta"><strong>{fmt(o.amount_stroops / 10_000_000)} XLM</strong><small>{o.items?.length ? o.items.map((x) => `${x.name || campaigns.find((c) => c.id === o.campaign_id)?.variants[x.variant_id]?.name || `Variant ${x.variant_id + 1}`} x ${x.qty}`).join(', ') : `${o.qty} unit${o.qty === 1 ? '' : 's'}`} , {o.received_at ? 'Received' : 'In progress'}</small></span>
            <span className="show-open">Open →</span>
          </button>
        ))}</div>
      ) : <div className="panel empty-state"><h3>No orders yet</h3><p className="muted">Preorders you back will show up here.</p>
        <div className="btn-row empty-actions"><button className="btn btn-primary" onClick={() => go('/campaign')}>Browse campaigns</button></div></div>}
    </section>
  );
  const order = orders.find((o) => o.id === orderId);
  const c = order ? campaigns.find((x) => x.id === order.campaign_id) : undefined;
  if (!order || !c) return (
    <section className="section dash-page"><BackButton label="Your orders" onClick={() => setOrderId('')} /><BackendRequired title="Campaign details are loading" /></section>
  );
  const context = `vavia-order:${orderId}:campaign:${c.id}`;
  return (
    <section className="section dash-page">
      <BackButton label="Your orders" onClick={() => setOrderId('')} />
      <PageHead eyebrow="My orders" title={order?.title || 'Your order'} sub="Delivery, tracking, and money actions for this order." />
      <PreorderTicket data={{ campaign: c, variantName: order.items?.length
          ? order.items.map((x) => `${x.name || c.variants[x.variant_id]?.name || `Variant ${x.variant_id + 1}`} x ${x.qty}`).join(', ')
          : c.variants[order.variant_id]?.name || `Variant ${order.variant_id + 1}`,
        qty: order.qty, total: order.amount_stroops / 10_000_000, receipt: order.receipt, tx: '',
        buyerName: profile.displayName || 'Vavia buyer' }} />
      <CampaignGallery campaign={c} compact />
      <div className="split">
        <div className="panel">
          <div className="stats">
            <Stat label="Your quantity" value={String(order.qty)} />
            <Stat label="Campaign units" value={`${c.units} / ${c.softUnits}`} />
            <Stat label="Locked" value={`${fmt(c.raised)} XLM`} />
            <Stat label="Phase" value={c.phase} />
          </div>
          {order && <p className="receipt">Receipt {order.receipt}, total {fmt(order.amount_stroops / 10_000_000)} XLM{order.shipping_stroops ? `, including ${fmt(order.shipping_stroops / 10_000_000)} XLM shipping` : ''}</p>}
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
          <Note>Refund and dispute money actions are signed in the live panel below. Vavia never moves your funds.</Note>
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
          <Note>Encrypted in this browser for the seller only. Deleted after receipt and the dispute window.</Note>
        </form>
      </div>
      <LivePanel campaign={c} campaignId={c.id} variantId={order.variant_id} quantity={order.qty} context="buyer" />
    </section>
  );
}
