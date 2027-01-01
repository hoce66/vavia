import { useEffect, useState } from 'react';
import { BackButton, BackendRequired, CampaignCard, CampaignGallery, CreatorIdentity, LivePanel, Note, PageHead, Stat, go, useWallet } from '../components/ui';
import { apiGet, apiPost } from '../lib/api';
import { LEGACY_SELLER_KEY_MESSAGE, decryptSurveyAsSeller, deriveSellerKey, sellerKeyMessage } from '../lib/crypto';
import OrderChat from '../components/OrderChat';
import { effectiveStatus, feeOf, fmt, orderProductKind, productionOf, statusLabel, useStore, type BackendOrder } from '../lib/state';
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
  const [statusBusy, setStatusBusy] = useState('');
  const [digitalSaved, setDigitalSaved] = useState<{ method: string; title: string; released: boolean; codes: number } | null>(null);
  const [digitalForm, setDigitalForm] = useState({ method: 'link', title: '', instructions: '', secret: '', codes: '' });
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
    setUrl(''); setPickupCode(''); setTxHashes(''); setSellerOrders([]);
    setDigitalSaved(null);
    setDigitalForm({ method: 'link', title: '', instructions: '', secret: '', codes: '' });
  }, [selectedId, backendToken, wallet?.address]);
  useEffect(() => {
    if (!c || c.productKind !== 'digital' || !backendToken) return;
    let live = true;
    apiGet(`/campaigns/digital-delivery?campaign_id=${c.id}`, backendToken)
      .then((r) => {
        if (!live) return;
        const d = (r.delivery || r) as Record<string, unknown>;
        if (d && (d.method || d.title || r.saved || r.available)) {
          setDigitalSaved({
            method: String(d.method || 'link'), title: String(d.title || ''),
            released: Boolean(d.released ?? r.released),
            codes: Number(d.codes_count ?? d.code_count ?? (Array.isArray(d.codes) ? d.codes.length : 0)),
          });
        }
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [c?.id, c?.productKind, backendToken]);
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
  const status = effectiveStatus(c);
  const kind = orderProductKind(c);
  const pastMinimum = !['open', 'cancelled', 'failed'].includes(status);
  const moveStatus = async (next: string, label: string) => {
    setStatusBusy(next);
    try {
      await apiPost('/campaigns/status', backendToken, { campaign_id: c.id, status: next });
      await refresh();
      say(`Campaign status is now ${label}. Buyers see this on their order page.`, 'success');
    } catch (e) { say(e instanceof Error ? e.message : 'Status did not change.', 'error'); }
    finally { setStatusBusy(''); }
  };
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
      {c.buyers === 0 && c.units === 0
        ? <div className="btn-row"><button type="button" className="btn" onClick={() => go(`/create?edit=${c.id}`)}>Edit campaign</button><span className="muted small">No buyer yet, so everything can still change. Changing price, stock, target, deadline, or shipping cancels the old on-chain campaign and creates a new one for this same page.</span></div>
        : <Note>Editing is locked now that a buyer has joined. Price, target, deadline, and shipping stay as buyers saw them.</Note>}
      <div className="stats">
        <Stat label="Status" value={statusLabel(status)} /><Stat label="Raised" value={`${fmt(c.raised)} XLM`} />
        <Stat label="Units" value={`${c.units} / ${c.softUnits} minimum`} /><Stat label="Buyers" value={String(c.buyers)} />
        <Stat label="Fee if funded" value={`${fmt(feeOf(c.productRaised))} XLM`} /><Stat label="Production" value={`${fmt(productionOf(c.productRaised))} XLM`} />
        <Stat label="Locked remainder" value={`${fmt(Math.max(0, c.raised - c.feePaid - c.productionPaid - c.finalPaid))} XLM`} />
        <Stat label="Ships by" value={c.shipsBy} />
      </div>
      <div className="panel campaign-status-panel">
        <div className="order-status-head">
          <h3>Campaign status</h3>
          <span className={`phase-pill phase-${status}`}>{statusLabel(status)}</span>
        </div>
        <p className="muted">
          {status === 'open' && `Open for preorders, ${c.units} of ${c.softUnits} units so far. Production opens when the minimum is reached.`}
          {status === 'minimum_reached' && (kind === 'digital'
            ? 'The minimum is reached. Save the digital delivery below, then release it to buyers.'
            : 'The minimum is reached. Start production to open delivery addresses and pickup codes for buyers.')}
          {status === 'in_production' && (kind === 'digital'
            ? 'In production. Release the digital delivery below when it is ready.'
            : 'In production. Buyers can now save a delivery address or pickup code. Mark it ready when packed.')}
          {status === 'ready_to_ship' && 'Ready to ship. Add private tracking per order below, buyers confirm receipt after delivery.'}
          {status === 'ready_for_pickup' && 'Ready for pickup. Verify each buyer pickup code below.'}
          {status === 'digital_ready' && 'Digital delivery is released. Buyers see it on their order page.'}
          {['shipped', 'delivered', 'completed'].includes(status) && 'This campaign is in its final stage. Money actions stay in the live panel below.'}
          {['refunded', 'cancelled', 'failed'].includes(status) && 'This campaign ended. Buyers claim refunds from the campaign page.'}
          {status === 'disputed' && 'A dispute is open. The arbiter decides how the locked money moves.'}
        </p>
        <div className="btn-row">
          {status === 'minimum_reached' && (
            <button className="btn btn-primary" disabled={Boolean(statusBusy)} onClick={() => void moveStatus('in_production', 'In production')}>
              {statusBusy === 'in_production' ? 'Saving...' : 'Start production'}
            </button>
          )}
          {kind === 'physical' && status === 'in_production' && (<>
            <button className="btn btn-primary" disabled={Boolean(statusBusy)} onClick={() => void moveStatus('ready_to_ship', 'Ready to ship')}>Ready to ship</button>
            <button className="btn" disabled={Boolean(statusBusy)} onClick={() => void moveStatus('ready_for_pickup', 'Ready for pickup')}>Ready for pickup</button>
          </>)}
          {kind === 'digital' && ['minimum_reached', 'in_production'].includes(status) && (
            <span className="muted small">Use the digital delivery form below to release to buyers.</span>
          )}
        </div>
      </div>
      {kind === 'digital' && (
        <form className="panel digital-delivery-form" onSubmit={async (e) => {
          e.preventDefault();
          setStatusBusy('digital-save');
          try {
            const codes = digitalForm.codes.split('\n').map((x) => x.trim()).filter(Boolean);
            await apiPost('/campaigns/digital-delivery', backendToken, {
              campaign_id: c.id, method: digitalForm.method,
              title: digitalForm.title.trim(), instructions: digitalForm.instructions.trim(),
              ...(digitalForm.method === 'unique_code' ? { codes } : { secret: digitalForm.secret.trim() }),
            });
            setDigitalSaved({ method: digitalForm.method, title: digitalForm.title.trim(), released: digitalSaved?.released || false, codes: codes.length });
            setDigitalForm((p) => ({ ...p, secret: '', codes: '' }));
            say('Digital delivery saved. The secret is stored for buyers and is not shown here again.', 'success');
          } catch (err) { say(err instanceof Error ? err.message : 'Digital delivery did not save.', 'error'); }
          finally { setStatusBusy(''); }
        }}>
          <h3>Digital delivery</h3>
          {digitalSaved
            ? <p className="receipt">Saved: {digitalSaved.title || 'Untitled delivery'}, method {digitalSaved.method.replace(/_/g, ' ')}{digitalSaved.codes ? `, ${digitalSaved.codes} codes` : ''}{digitalSaved.released ? ', released to buyers' : ', not released yet'}. Secrets and codes are never shown here again. Saving again adds new codes and updates the title and instructions.</p>
            : <p className="muted">Nothing saved yet. Buyers see this on their order page only after you release it, and only once the minimum is reached.</p>}
          <div className="form-grid">
            <label>Method
              <select value={digitalForm.method} onChange={(e) => setDigitalForm((p) => ({ ...p, method: e.target.value }))}>
                <option value="link">Private link</option>
                <option value="instructions">Instructions with a secret</option>
                <option value="unique_code">Unique code per buyer</option>
              </select>
            </label>
            <label>Title<input value={digitalForm.title} maxLength={120} placeholder="Your download is ready"
              onChange={(e) => setDigitalForm((p) => ({ ...p, title: e.target.value }))} required /></label>
            <label className="wide">Instructions<textarea value={digitalForm.instructions} rows={3}
              placeholder="How buyers use the link or code, in plain words."
              onChange={(e) => setDigitalForm((p) => ({ ...p, instructions: e.target.value }))} /></label>
            {digitalForm.method === 'unique_code'
              ? <label className="wide">Codes, one per line<textarea value={digitalForm.codes} rows={5}
                  placeholder={'CODE-0001\nCODE-0002'}
                  onChange={(e) => setDigitalForm((p) => ({ ...p, codes: e.target.value }))} required /></label>
              : <label className="wide">{digitalForm.method === 'link' ? 'Private link (https)' : 'Secret'}
                  <input value={digitalForm.secret} placeholder={digitalForm.method === 'link' ? 'https://...' : 'Shared secret for buyers'}
                    onChange={(e) => setDigitalForm((p) => ({ ...p, secret: e.target.value }))} required /></label>}
          </div>
          <div className="btn-row">
            <button className="btn" type="submit" disabled={statusBusy === 'digital-save'}>
              {statusBusy === 'digital-save' ? 'Saving...' : digitalSaved ? 'Replace saved delivery' : 'Save digital delivery'}
            </button>
            <button type="button" className="btn btn-primary"
              disabled={!digitalSaved || digitalSaved.released || !pastMinimum || statusBusy === 'digital-release'}
              onClick={async () => {
                setStatusBusy('digital-release');
                try {
                  await apiPost('/campaigns/digital-delivery/release', backendToken, { campaign_id: c.id });
                  setDigitalSaved((p) => (p ? { ...p, released: true } : p));
                  await refresh();
                  say('Digital delivery released. Buyers can open it from My orders.', 'success');
                } catch (err) { say(err instanceof Error ? err.message : 'Release did not go through.', 'error'); }
                finally { setStatusBusy(''); }
              }}>
              {digitalSaved?.released ? 'Released to buyers' : 'Release digital delivery'}
            </button>
          </div>
          {!pastMinimum && <Note>Release opens after the minimum is reached. You can save the delivery now so it is ready.</Note>}
        </form>
      )}
      <div className="split">
        <div className="panel">
          <h3>Orders by variant</h3>
          {c.variants.map((v) => <div className="row" key={v.name}><span>{v.name}</span><span>{v.claimed} / {v.quota}</span><strong>{v.price} XLM</strong></div>)}
          <h3>Orders</h3>
          {sellerOrders.length ? (
            <div className="seller-order-list">{sellerOrders.map((o) => (
              <button type="button" key={o.id} className={`seller-order ${orderId === o.id ? 'selected' : ''}`} onClick={() => { setOrderId(o.id); setSurvey(null); }}>
                <span><strong>{o.items?.length ? o.items.map((x) => `${x.name || c.variants[x.variant_id]?.name || `Variant ${x.variant_id + 1}`} x ${x.qty}`).join(', ') : c.variants[o.variant_id]?.name || `Variant ${o.variant_id + 1}`}</strong><small>Receipt {o.receipt}, {o.qty} unit{o.qty === 1 ? '' : 's'}</small></span>
                <span><strong>{fmt(o.amount_stroops / 10_000_000)} XLM</strong><small>{statusLabel(effectiveStatus(c, o))}</small></span>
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
          {!pastMinimum && <p className="warn-box">Delivery details open after the minimum is reached ({c.units} of {c.softUnits} units). Buyers have not been asked for an address yet.</p>}
          <div className="btn-row">
            <button className="btn btn-primary" disabled={!orderId || !wallet || !pastMinimum} onClick={async () => {
              if (!wallet) return;
              try {
                const stellar = await import('../lib/stellar');
                const r = await apiGet(`/survey?order_id=${encodeURIComponent(orderId)}`, backendToken);
                const context = `vavia-order:${orderId}:campaign:${c.id}`;
                let plain: Record<string, unknown>;
                try {
                  const signed = await stellar.signWalletMessage(sellerKeyMessage(wallet.address), wallet.address);
                  plain = await decryptSurveyAsSeller(r.encrypted, deriveSellerKey(signed.bytes, wallet.address), context);
                } catch (first) {
                  // Backward compatibility for surveys encrypted to the
                  // legacy v1 seller key before domain separation.
                  if (!(first instanceof Error) || !first.message.includes('different seller key')) throw first;
                  const legacy = await stellar.signWalletMessage(LEGACY_SELLER_KEY_MESSAGE, wallet.address);
                  plain = await decryptSurveyAsSeller(r.encrypted, deriveSellerKey(legacy.bytes, wallet.address, 1), context);
                }
                setSurvey(plain);
                say('Survey decrypted in your browser only.');
              } catch (e) { setSurvey(null); say(e instanceof Error ? e.message : 'Could not decrypt survey.'); }
            }}>Decrypt survey as seller</button>
          </div>
          {survey && <div className="receipt">{Object.entries(survey).map(([k, v]) => <div key={k}><strong>{k}:</strong> {String(v)}</div>)}</div>}
          <h3>Pickup verification</h3>
          {!['ready_for_pickup', 'in_production'].includes(status) && <p className="muted small">Pickup verification opens in production and at Ready for pickup. Current status: {statusLabel(status)}.</p>}
          <div className="form-grid">
            <label>Pickup code<input value={pickupCode} onChange={(e) => setPickupCode(e.target.value)} /></label>
          </div>
          <button className="btn" disabled={!orderId || !pickupCode || !['ready_for_pickup', 'in_production'].includes(status)} onClick={async () => {
            try {
              const r = await apiPost('/pickup/verify', backendToken, { order_id: orderId, pickup_code: pickupCode });
              say(`Pickup verified. Private data deletes after dispute window on ${new Date(r.delete_after_dispute_deadline * 1000).toLocaleDateString()}.`);
              setSurvey(null); setPickupCode('');
            } catch (e) { say(e instanceof Error ? e.message : 'Pickup code did not match.'); }
          }}>Verify pickup</button>
          <h3>Private tracking</h3>
          {!['ready_to_ship', 'in_production'].includes(status) && <p className="muted small">Tracking opens in production and at Ready to ship. Current status: {statusLabel(status)}.</p>}
          <div className="form-grid">
            <label>Carrier<input value={courier} onChange={(e) => setCourier(e.target.value)} /></label>
            <label>Tracking number<input value={tracking} onChange={(e) => setTracking(e.target.value)} /></label>
            <label className="wide">Tracking link, optional<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://..." /></label>
          </div>
          <button className="btn btn-primary" disabled={!orderId || !courier || !tracking || !['ready_to_ship', 'in_production'].includes(status)} onClick={async () => {
            if (url && !safeHttps(url)) { say('Tracking link must start with https://'); return; }
            try {
              await apiPost('/tracking', backendToken, { order_id: orderId, carrier: courier, tracking_number: tracking, tracking_url: safeHttps(url) || undefined });
              setTracking(''); say('Tracking saved privately for this buyer and seller only.');
            } catch (e) { say(e instanceof Error ? e.message : 'Could not save tracking.'); }
          }}>Save private tracking</button>
        </div>
      </div>
      <div className="panel">
        {orderId
          ? <OrderChat orderId={orderId} role="seller" otherLabel="the buyer" />
          : <><h3>Order chat</h3><p className="muted">Pick an order from the list to chat with that buyer.</p></>}
      </div>
      <LivePanel campaign={c} campaignId={c.id} context="seller" />
    </section>
  );
}
