import { useEffect, useState } from 'react';
import { BackButton, BackendRequired, CampaignCard, CampaignGallery, CreatorIdentity, LivePanel, Note, PageHead, Stat, go, useWallet } from '../components/ui';
import { apiGet, apiPost } from '../lib/api';
import { decryptSurveyAsSeller, deriveSellerKey } from '../lib/crypto';
import { feeOf, fmt, productionOf, useStore, type BackendOrder } from '../lib/state';
import { safeHttps, toCsv } from '../lib/csv';

export default function Seller() {
  const wallet = useWallet();
  const { campaigns, backendToken, backendStatus, say, refresh } = useStore();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const mine = wallet ? campaigns.filter((x) => x.seller === wallet.address) : [];
  const c = mine.find((x) => x.id === selectedId) || null;
  const [orderId, setOrderId] = useState('');
  const [survey, setSurvey] = useState<Record<string, unknown> | null>(null);
  const [courier, setCourier] = useState('');
  const [tracking, setTracking] = useState('');
  const [url, setUrl] = useState('');
  const [pickupCode, setPickupCode] = useState('');
  const [txHashes, setTxHashes] = useState('');
  const [sellerOrders, setSellerOrders] = useState<BackendOrder[]>([]);
  useEffect(() => {
    if (!c || !backendToken) { setSellerOrders([]); return; }
    let live = true;
    apiGet(`/seller/orders?campaign_id=${c.id}`, backendToken)
      .then((r) => { if (live) setSellerOrders(r.orders || []); })
      .catch(() => { if (live) setSellerOrders([]); });
    return () => { live = false; };
  }, [c?.id, backendToken]);
  useEffect(() => {
    setOrderId(''); setSurvey(null); setCourier(''); setTracking('');
    setUrl(''); setPickupCode(''); setTxHashes('');
  }, [selectedId]);
  useEffect(() => {
    setSurvey(null); setCourier(''); setTracking(''); setUrl(''); setPickupCode('');
  }, [orderId]);
  if (backendStatus !== 'ready' || !backendToken) return (
    <section className="section dash-page"><PageHead eyebrow="Selling" title="Your campaigns" sub="Releases, orders, and delivery." /><BackendRequired title="Connect to see your campaigns" /></section>
  );
  if (!c) return (
    <section className="section dash-page">
      <PageHead eyebrow="Selling" title="Your campaigns" sub="Pick one to manage production, orders, and delivery." />
      {mine.length ? <div className="show-grid">{mine.map((x) => <CampaignCard key={x.id} campaign={x} actionLabel="Manage" onOpen={() => setSelectedId(x.id)} />)}</div>
        : <div className="panel empty-state"><h3>No campaigns yet</h3><p className="muted">Campaigns from this wallet will show up here.</p>
          <div className="btn-row empty-actions"><button className="btn btn-primary" onClick={() => go('/create')}>Create a preorder</button></div></div>}
    </section>
  );
  const exportCsv = () => {
    const rows = [['variant', 'price_xlm', 'claimed', 'quota'], ...c.variants.map((v) => [v.name, v.price, v.claimed, v.quota])];
    const blob = new Blob([toCsv(rows)], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'vavia-orders-aggregate.csv'; a.click();
    URL.revokeObjectURL(a.href); say('Aggregate exported. No names, addresses, phone numbers, or tracking.');
  };
  return (
    <section className="section dash-page">
      <BackButton label="Your campaigns" onClick={() => setSelectedId(null)} />
      <PageHead eyebrow="Selling" title={c.title} sub="Production, orders, and delivery for this campaign."
        action={<CreatorIdentity campaign={c} />} />
      <CampaignGallery campaign={c} compact />
      <div className="stats">
        <Stat label="Phase" value={c.phase} /><Stat label="Raised" value={`${fmt(c.raised)} XLM`} />
        <Stat label="Units" value={`${c.units} / ${c.softUnits} minimum`} /><Stat label="Buyers" value={String(c.buyers)} />
        <Stat label="Fee if funded" value={`${fmt(feeOf(c.raised))} XLM`} /><Stat label="Production" value={`${fmt(productionOf(c.raised))} XLM`} />
        <Stat label="Locked remainder" value={`${fmt(Math.max(0, c.raised - c.feePaid - c.productionPaid - c.finalPaid))} XLM`} />
        <Stat label="Ships by" value={c.shipsBy} />
      </div>
      <div className="split">
        <div className="panel">
          <h3>Orders by variant</h3>
          {c.variants.map((v) => <div className="row" key={v.name}><span>{v.name}</span><span>{v.claimed} / {v.quota}</span><strong>{v.price} XLM</strong></div>)}
          <h3>Orders</h3>
          {sellerOrders.length ? (
            <div className="seller-order-list">{sellerOrders.map((o) => (
              <button type="button" key={o.id} className={`seller-order ${orderId === o.id ? 'selected' : ''}`} onClick={() => { setOrderId(o.id); setSurvey(null); }}>
                <span><strong>{o.items?.length ? o.items.map((x) => `${x.name || c.variants[x.variant_id]?.name || `Variant ${x.variant_id + 1}`} x ${x.qty}`).join(', ') : c.variants[o.variant_id]?.name || `Variant ${o.variant_id + 1}`}</strong><small>Receipt {o.receipt}, {o.qty} unit{o.qty === 1 ? '' : 's'}</small></span>
                <span><strong>{fmt(o.amount_stroops / 10_000_000)} XLM</strong><small>{o.status || 'joined'}</small></span>
              </button>
            ))}</div>
          ) : <p className="muted">No buyer orders yet. Orders will appear here to click.</p>}
          <button className="btn" onClick={exportCsv}>Export aggregate CSV</button>
          <Note>CSV carries variant counts only. Personal data never enters exports.</Note>
          <h3>Complete campaign proof</h3>
          <label>Transaction hashes, one per line<textarea value={txHashes} onChange={(e) => setTxHashes(e.target.value)} rows={3} placeholder="64 character hex hash" /></label>
          <button className="btn btn-primary" onClick={async () => {
            try {
              const hashes = txHashes.split(/\s+/).map((x) => x.trim()).filter(Boolean);
              const r = await apiPost('/campaigns/complete', backendToken, { campaign_id: c.id, tx_hashes: hashes });
              say(`Anonymous aggregate saved: ${r.buyers} buyers, ${r.units} units. Personal data is not included.`);
              await refresh();
            } catch (e) { say(e instanceof Error ? e.message : 'Could not save aggregate proof.'); }
          }}>Save anonymous aggregate</button>
        </div>
        <div className="panel">
          <h3>Private fulfillment</h3><Note>Addresses stay encrypted until your browser decrypts them. Owner and support cannot read them.</Note>
          
          <p className="receipt">{orderId ? `Selected order: ${sellerOrders.find((o) => o.id === orderId)?.receipt || orderId}` : 'Pick an order from the list first.'}</p>
          <div className="btn-row">
            <button className="btn btn-primary" disabled={!orderId || !wallet} onClick={async () => {
              if (!wallet) return;
              try {
                const stellar = await import('../lib/stellar');
                const signed = await stellar.signWalletMessage('Vavia seller survey encryption key v1', wallet.address);
                const key = deriveSellerKey(signed.bytes, wallet.address);
                const r = await apiGet(`/survey?order_id=${encodeURIComponent(orderId)}`, backendToken);
                const plain = await decryptSurveyAsSeller(r.encrypted, key, `vavia-order:${orderId}:campaign:${c.id}`);
                setSurvey(plain);
                say('Survey decrypted in your browser only.');
              } catch (e) { setSurvey(null); say(e instanceof Error ? e.message : 'Could not decrypt survey.'); }
            }}>Decrypt survey as seller</button>
          </div>
          {survey && <div className="receipt">{Object.entries(survey).map(([k, v]) => <div key={k}><strong>{k}:</strong> {String(v)}</div>)}</div>}
          <h3>Pickup verification</h3>
          <div className="form-grid">
            <label>Pickup code<input value={pickupCode} onChange={(e) => setPickupCode(e.target.value)} /></label>
          </div>
          <button className="btn" disabled={!orderId || !pickupCode} onClick={async () => {
            try {
              const r = await apiPost('/pickup/verify', backendToken, { order_id: orderId, pickup_code: pickupCode });
              say(`Pickup verified. Private data deletes after dispute window on ${new Date(r.delete_after_dispute_deadline * 1000).toLocaleDateString()}.`);
              setSurvey(null); setPickupCode('');
            } catch (e) { say(e instanceof Error ? e.message : 'Pickup code did not match.'); }
          }}>Verify pickup</button>
          <h3>Private tracking</h3>
          <div className="form-grid">
            <label>Carrier<input value={courier} onChange={(e) => setCourier(e.target.value)} /></label>
            <label>Tracking number<input value={tracking} onChange={(e) => setTracking(e.target.value)} /></label>
            <label className="wide">Tracking link, optional<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://..." /></label>
          </div>
          <button className="btn btn-primary" disabled={!orderId || !courier || !tracking} onClick={async () => {
            if (url && !safeHttps(url)) { say('Tracking link must start with https://'); return; }
            try {
              await apiPost('/tracking', backendToken, { order_id: orderId, carrier: courier, tracking_number: tracking, tracking_url: safeHttps(url) || undefined });
              setTracking(''); say('Tracking saved privately for this buyer and seller only.');
            } catch (e) { say(e instanceof Error ? e.message : 'Could not save tracking.'); }
          }}>Save private tracking</button>
        </div>
      </div>
      <LivePanel campaign={c} campaignId={c.id} context="seller" />
    </section>
  );
}
