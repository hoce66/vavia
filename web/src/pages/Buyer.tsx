import { useEffect, useState } from 'react';
import { BackButton, BackendRequired, CampaignGallery, Note, TicketButton, PageHead, Stat, go, productFallback } from '../components/ui';
import OrderChat from '../components/OrderChat';
import { apiGet, apiPost } from '../lib/api';
import { encryptSurveyForSeller, makePickupCode } from '../lib/crypto';
import { explorerTx } from '../lib/config';
import { effectiveStatus, fmt, orderProductKind, statusLabel, useStore, type FulfillmentStatus } from '../lib/state';

type DigitalDelivery = {
  available: boolean; title: string; instructions: string; secret: string; link: string;
};

function timelineSteps(kind: 'physical' | 'digital', status: FulfillmentStatus): FulfillmentStatus[] {
  if (kind === 'digital') return ['open', 'minimum_reached', 'digital_ready', 'completed'];
  if (status === 'ready_for_pickup') return ['open', 'minimum_reached', 'in_production', 'ready_for_pickup', 'delivered', 'completed'];
  return ['open', 'minimum_reached', 'in_production', 'ready_to_ship', 'shipped', 'delivered', 'completed'];
}

export default function Buyer() {
  const { campaigns, backendToken, backendStatus, orders, loadOrders, say, profile } = useStore();
  const [orderId, setOrderId] = useState('');
  const [mode, setMode] = useState<'delivery' | 'pickup'>('delivery');
  const [pickupCode, setPickupCode] = useState('');
  const [tracking, setTracking] = useState('');
  const [digital, setDigital] = useState<DigitalDelivery | null>(null);
  const [digitalError, setDigitalError] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', address: '', city: '', postcode: '', country: '' });
  const set = (k: string, v: string) => setForm((p) => ({ ...p, [k]: v }));
  useEffect(() => { if (backendToken) loadOrders().catch(() => undefined); }, [backendToken, loadOrders]);
  useEffect(() => {
    setMode('delivery'); setPickupCode(''); setTracking(''); setDigital(null); setDigitalError('');
    setForm({ name: '', phone: '', address: '', city: '', postcode: '', country: '' });
  }, [orderId, backendToken]);
  useEffect(() => { setOrderId(''); }, [backendToken]);
  const order = orders.find((o) => o.id === orderId);
  const c = order ? campaigns.find((x) => x.id === order.campaign_id) : undefined;
  const kind = c && order ? orderProductKind(c, order) : 'physical';
  useEffect(() => {
    if (!orderId || !backendToken || kind !== 'digital') return;
    let live = true;
    apiGet(`/orders/digital-delivery?order_id=${encodeURIComponent(orderId)}`, backendToken)
      .then((r) => {
        if (!live) return;
        const d = (r.delivery || r) as Record<string, unknown>;
        const secret = String(d.secret || d.code || d.unique_code || '');
        const link = String(d.link || d.url || (String(d.method || '') === 'link' ? secret : '') || '');
        setDigital({
          available: Boolean(r.available ?? d.available ?? (secret || link || d.instructions)),
          title: String(d.title || 'Your digital delivery'),
          instructions: String(d.instructions || ''),
          secret: link && secret === link ? '' : secret,
          link: /^https:\/\//i.test(link) ? link : '',
        });
        setDigitalError('');
      })
      .catch((e) => { if (live) setDigitalError(e instanceof Error ? e.message : 'Digital delivery could not load.'); });
    return () => { live = false; };
  }, [orderId, backendToken, kind]);
  if (backendStatus !== 'ready' || !backendToken) return (
    <section className="section dash-page"><PageHead eyebrow="My orders" title="Your orders" sub="Delivery, refunds, and receipts." /><BackendRequired title="Connect to see your orders" /></section>
  );
  if (!orderId) return (
    <section className="section dash-page">
      <PageHead eyebrow="My orders" title="Your orders" sub="Pick one for its status, delivery, and chat." />
      {orders.length ? (
        <div className="order-list">{orders.map((o) => {
          const oc = campaigns.find((x) => x.id === o.campaign_id);
          return (
          <div className="order-card" key={o.id}>
            <button type="button" className="order-card-open" onClick={() => setOrderId(o.id)}>
              <span className="order-thumb" aria-hidden="true"><img src={oc?.images[0] || productFallback(o.title)} alt="" /></span>
              <span className="order-card-main"><strong>{o.title}</strong><small>Order {o.receipt}{o.created_at ? `, ${new Date(o.created_at).toLocaleDateString()}` : ''}</small></span>
              <span className="order-card-meta"><strong>{fmt(o.amount_stroops / 10_000_000)} XLM</strong><small>{o.items?.length ? o.items.map((x) => `${x.name || oc?.variants[x.variant_id]?.name || `Variant ${x.variant_id + 1}`} x ${x.qty}`).join(', ') : `${o.qty} unit${o.qty === 1 ? '' : 's'}`}, {oc ? statusLabel(effectiveStatus(oc, o)) : statusLabel(o.fulfillment_status || o.order_status || o.status)}</small></span>
              <span className="show-open">Open →</span>
            </button>
            {oc && <TicketButton label="View ticket" data={{ campaign: oc, variantName: o.items?.length
                ? o.items.map((x) => `${x.name || oc.variants[x.variant_id]?.name || `Variant ${x.variant_id + 1}`} x ${x.qty}`).join(', ')
                : oc.variants[o.variant_id]?.name || `Variant ${o.variant_id + 1}`,
              qty: o.qty, total: o.amount_stroops / 10_000_000, receipt: o.receipt, tx: o.tx_hash || '',
              buyerName: profile.displayName || 'Vavia buyer' }} />}
          </div>
          );
        })}</div>
      ) : <div className="panel empty-state"><h3>No orders yet</h3><p className="muted">Preorders you back will show up here.</p>
        <div className="btn-row empty-actions"><button className="btn btn-primary" onClick={() => go('/campaign')}>Browse campaigns</button></div></div>}
    </section>
  );
  if (!order || !c) return (
    <section className="section dash-page"><BackButton label="Your orders" onClick={() => setOrderId('')} /><BackendRequired title="Campaign details are loading" /></section>
  );
  const context = `vavia-order:${orderId}:campaign:${c.id}`;
  const status = effectiveStatus(c, order);
  const steps = timelineSteps(kind, status);
  const stepIndex = status === 'delivered' && kind === 'digital' ? 2 : steps.indexOf(status);
  const terminal = ['refunded', 'cancelled', 'failed', 'disputed'].includes(status);
  const addressOpen = kind === 'physical' && ['in_production', 'ready_to_ship', 'ready_for_pickup'].includes(status);
  const canConfirm = ['shipped', 'ready_for_pickup', 'digital_ready'].includes(status) && !order.received_at;
  const canDispute = ['in_production', 'shipped', 'digital_ready', 'delivered'].includes(status);
  const statusNote: Record<string, string> = {
    open: `Waiting for the minimum. Progress is ${c.units} of ${c.softUnits} units. If the minimum is missed, you can claim back 100% of product money plus shipping locked; the Stellar network fee is not refunded.`,
    minimum_reached: kind === 'digital'
      ? 'The minimum is reached. The creator prepares your digital delivery next.'
      : 'The minimum is reached. Address and pickup open when the creator starts production.',
    in_production: 'The creator is making your order. Add your delivery address or pickup code now.',
    ready_to_ship: 'Your order is packed and ready to ship. Make sure your address is saved.',
    ready_for_pickup: 'Your order is ready for pickup. Bring your pickup code.',
    digital_ready: 'Your digital delivery is ready below.',
    shipped: 'Your order is on its way. Confirm received when it arrives.',
    delivered: 'Delivered. Thank you for backing this preorder.',
    completed: 'This order is complete.',
    refunded: 'This order was refunded.',
    cancelled: 'This campaign ended before production. Claim any refund from the campaign page.',
    failed: 'The minimum was missed. Claim your full refund from the campaign page.',
    disputed: 'A dispute is open. The arbiter decides how the locked money moves.',
  };
  return (
    <section className="section dash-page">
      <BackButton label="Your orders" onClick={() => setOrderId('')} />
      <PageHead eyebrow="My orders" title={order.title || 'Your order'} sub="Status, delivery, and chat for this order." />
      <div className="btn-row order-head-actions">
        <TicketButton label="View ticket" data={{ campaign: c, variantName: order.items?.length
            ? order.items.map((x) => `${x.name || c.variants[x.variant_id]?.name || `Variant ${x.variant_id + 1}`} x ${x.qty}`).join(', ')
            : c.variants[order.variant_id]?.name || `Variant ${order.variant_id + 1}`,
          qty: order.qty, total: order.amount_stroops / 10_000_000, receipt: order.receipt, tx: order.tx_hash || '',
          buyerName: profile.displayName || 'Vavia buyer' }} />
        <button type="button" className="btn" onClick={() => go(`/campaign?id=${c.id}`)}>View campaign</button>
      </div>
      <CampaignGallery campaign={c} compact />
      <div className="panel order-status-panel">
        <div className="order-status-head">
          <h3>{statusLabel(status)}</h3>
          <span className={`phase-pill phase-${status}`}>{statusLabel(status)}</span>
        </div>
        <p className="muted">{statusNote[status]}</p>
        {!terminal && (
          <ol className="status-timeline" aria-label={`Order status: ${statusLabel(status)}`}>
            {steps.map((s, i) => (
              <li key={s} className={i < stepIndex ? 'done' : i === stepIndex ? 'current' : ''}>
                <span aria-hidden="true">{i < stepIndex ? '✓' : i + 1}</span>{statusLabel(s)}
              </li>
            ))}
          </ol>
        )}
        <div className="stats">
          <Stat label="Your quantity" value={String(order.qty)} />
          <Stat label="Campaign units" value={`${c.units} / ${c.softUnits}`} />
          <Stat label="Locked" value={`${fmt(c.raised)} XLM`} />
          <Stat label="Product" value={kind === 'digital' ? 'Digital' : 'Physical'} />
        </div>
        <p className="receipt">Receipt {order.receipt}, total {fmt(order.amount_stroops / 10_000_000)} XLM{order.shipping_stroops ? `, including ${fmt(order.shipping_stroops / 10_000_000)} XLM shipping` : ''}</p>
        {order.tx_hash && <p className="receipt tx-hash-line">Lock transaction <a href={explorerTx(order.tx_hash)} target="_blank" rel="noreferrer">{order.tx_hash}</a></p>}
        {tracking && <p className="receipt">Your private tracking: {tracking}</p>}
        <div className="btn-row">
          {['shipped', 'delivered', 'completed'].includes(status) && (
            <button className="btn" onClick={async () => {
              try { const r = await apiGet(`/tracking?order_id=${encodeURIComponent(orderId)}`, backendToken); setTracking(`${r.carrier}, ${r.data}`); }
              catch (e) { say(e instanceof Error ? e.message : 'Tracking unavailable.'); }
            }}>Read private tracking</button>
          )}
          {canConfirm && (
            <button className="btn btn-primary" onClick={async () => {
              try {
                const r = await apiPost('/orders/received', backendToken, { order_id: orderId });
                say(`Receipt recorded. Address and tracking delete automatically after the dispute window ends on ${new Date(r.delete_after_dispute_deadline * 1000).toLocaleDateString()}.`, 'success');
                await loadOrders();
              } catch (e) { say(e instanceof Error ? e.message : 'Could not record receipt.', 'error'); }
            }}>Confirm received</button>
          )}
          {canDispute && (
            <button className="btn" onClick={async () => {
              try { await apiPost('/disputes', backendToken, { order_id: orderId }); say('Dispute opened. Private data stays encrypted until the arbiter resolves it.', 'success'); await loadOrders(); }
              catch (e) { say(e instanceof Error ? e.message : 'Could not open dispute.', 'error'); }
            }}>Open dispute</button>
          )}
        </div>
        <Note>Withdraw and refund money actions are signed on the campaign page, not here. Use View campaign above. Vavia never moves your funds.</Note>
      </div>
      <div className="split">
        {kind === 'digital' ? (
          <div className="panel digital-delivery-card">
            <h3>Digital delivery</h3>
            {digital?.available ? (<>
              <strong className="digital-title">{digital.title}</strong>
              {digital.instructions && <p>{digital.instructions}</p>}
              {digital.secret && (
                <div className="digital-secret">
                  <code>{digital.secret}</code>
                  <button type="button" className="btn btn-small" onClick={async () => {
                    await navigator.clipboard.writeText(digital.secret).catch(() => undefined);
                    say('Copied. Keep it private, it is yours only.', 'success');
                  }}>Copy</button>
                </div>
              )}
              {digital.link && <a className="btn btn-primary" href={digital.link} target="_blank" rel="noreferrer">Open your delivery</a>}
              <Note>This delivery is for your order only. Do not share it.</Note>
            </>) : (<>
              <p className="muted">
                {status === 'open'
                  ? `Nothing to download yet. The campaign is at ${c.units} of ${c.softUnits} units. Your delivery card appears here after the minimum is reached and the creator releases it.`
                  : 'The minimum is reached. Waiting for the creator to release your digital delivery. It will appear on this card.'}
              </p>
              {digitalError && <p className="warn-box">{digitalError}</p>}
            </>)}
          </div>
        ) : addressOpen ? (
          <form className="panel" onSubmit={async (e) => {
            e.preventDefault();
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
              say(mode === 'pickup' ? 'Pickup code encrypted for the seller. Save the code shown now.' : 'Address encrypted in your browser for the seller only. Only the encrypted copy is stored.', 'success');
            } catch (err) { say(err instanceof Error ? err.message : 'Could not save encrypted survey.', 'error'); }
          }}>
            <h3>Private fulfillment</h3>
            <p className="muted small">The minimum is reached and production has started, so delivery details are open now.</p>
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
            <button className="btn btn-primary btn-wide" type="submit">{mode === 'pickup' ? 'Encrypt pickup code for seller' : 'Encrypt address for seller'}</button>
            <Note>Encrypted in this browser for the seller only. Deleted after receipt and the dispute window.</Note>
          </form>
        ) : (
          <div className="panel fulfillment-locked">
            <h3>Delivery details are locked for now</h3>
            <p className="muted">
              {['shipped', 'delivered', 'completed'].includes(status)
                ? 'This order has moved past the address step. Tracking and receipt actions are in the status panel above.'
                : terminal
                  ? 'This campaign ended before delivery details were needed, so no address was collected.'
                  : `You do not need to share an address yet. Delivery and pickup open after the minimum is reached and the creator starts production. Progress is ${c.units} of ${c.softUnits} units.`}
            </p>
            {!terminal && !['shipped', 'delivered', 'completed'].includes(status) && (
              <div className="show-progress" aria-hidden="true">
                <span style={{ width: `${c.softUnits ? Math.min(100, Math.round((c.units / c.softUnits) * 100)) : 0}%` }} />
              </div>
            )}
            <Note>Collecting addresses only when they are needed keeps your private data out of campaigns that may not fund.</Note>
          </div>
        )}
        <div className="panel">
          <OrderChat orderId={orderId} role="buyer" otherLabel="the creator" />
        </div>
      </div>
    </section>
  );
}
