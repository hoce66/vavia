import { useState } from 'react';
import { BackendRequired, Note, PageHead, go, useWallet } from '../components/ui';
import { apiPost } from '../lib/api';
import { deriveSellerKey } from '../lib/crypto';
import { useStore } from '../lib/state';

const steps = ['Product', 'Target', 'Delivery', 'Review'];

export default function Create() {
  const wallet = useWallet();
  const { backendToken, backendStatus, say, refresh } = useStore();
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const [f, setF] = useState({
    campaignId: 2, title: 'Orbit Hoodie, Batch 01', description: 'Heavyweight fleece, produced only if the group target is reached.',
    supplier: '', arbiter: '', price: 42, softUnits: 120, hardUnits: 180, variant: 'Midnight Navy',
    shipsBy: '', reviewDays: 7, termsHash: '', shippingOn: true, shipLocal: 3, shipRegional: 5, shipInternational: 9, officialLinkUrl: '',
  });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: ['campaignId','price','softUnits','hardUnits','reviewDays','shipLocal','shipRegional','shipInternational'].includes(k) ? Number(v) : v }));
  const field = (label: string, k: keyof typeof f, type = 'text') => (
    <label>{label}<input type={type} value={f[k] as string | number} onChange={(e) => set(k, e.target.value)} /></label>
  );
  if (backendStatus !== 'ready' || !backendToken) return (
    <section className="section narrow dash-page"><PageHead eyebrow="Create" title="Start a preorder" sub="Four short steps." /><BackendRequired title="Connect to start" /></section>
  );
  const valid = [
    Boolean(f.title.trim() && f.variant.trim() && f.price > 0),
    Boolean(f.campaignId >= 1 && f.softUnits >= 1 && f.hardUnits >= f.softUnits && f.arbiter.trim()),
    Boolean(f.shipsBy.trim()),
    true,
  ][step];
  const submit = async () => {
    if (!wallet) return;
    setBusy(true);
    try {
      const stellar = await import('../lib/stellar');
      const signed = await stellar.signWalletMessage('Vavia seller survey encryption key v1', wallet.address);
      const sellerKey = deriveSellerKey(signed.bytes, wallet.address);
      await apiPost('/me/encryption-key', backendToken, { public_key: sellerKey.publicKey, fingerprint: sellerKey.fingerprint });
      await apiPost('/campaigns', backendToken, {
        campaign_id: f.campaignId, supplier: f.supplier || null, arbiter: f.arbiter, title: f.title,
        description: f.description, terms_hash: f.termsHash,
        soft_units: f.softUnits, soft_funds_stroops: f.softUnits * f.price * 10_000_000,
        hard_units: f.hardUnits, hard_funds_stroops: f.hardUnits * f.price * 10_000_000,
        ships_by: f.shipsBy, review_days: f.reviewDays, phase: 'open', official_link_url: f.officialLinkUrl || null,
        variants: [{ name: f.variant, price: f.price, quota: f.hardUnits, claimed: 0, shipping_enabled: f.shippingOn, shipping_zones: f.shippingOn ? [{ name: 'Local', price: f.shipLocal }, { name: 'Regional', price: f.shipRegional }, { name: 'International', price: f.shipInternational }] : [] }],
      });
      await refresh();
      say('Your preorder is saved and ready to share.');
      go('/campaign');
    } catch (err) { say(err instanceof Error ? err.message : 'Could not register campaign.'); }
    finally { setBusy(false); }
  };
  return (
    <section className="section narrow dash-page">
      <PageHead eyebrow="Create" title="Start a preorder" sub="One decision at a time. Terms lock at the first buyer." />
      <ol className="wizard-steps" aria-label="Create steps">
        {steps.map((s, i) => (
          <li key={s} className={i === step ? 'active' : i < step ? 'done' : ''}>
            <button type="button" disabled={i > step} onClick={() => setStep(i)}><span>{i < step ? '✓' : i + 1}</span>{s}</button>
          </li>
        ))}
      </ol>
      <form className="panel wizard-panel" onSubmit={(e) => { e.preventDefault(); if (step < 3) { if (valid) setStep(step + 1); } else void submit(); }}>
        {step === 0 && (<>
          <h3>What are you making?</h3>
          <div className="form-grid">
            {field('Product', 'title')}{field('Variant', 'variant')}
            <label className="wide">Description<textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
            {field('Price (XLM)', 'price', 'number')}
          </div>
          <Note>Prices can differ per size or variant in the contract campaign.</Note>
        </>)}
        {step === 1 && (<>
          <h3>Target and people</h3>
          <div className="form-grid">
            {field('On-chain campaign ID', 'campaignId', 'number')}{field('Minimum units', 'softUnits', 'number')}
            {field('Maximum units', 'hardUnits', 'number')}{field('Dispute review days', 'reviewDays', 'number')}
            {field('Supplier Stellar address', 'supplier')}{field('Arbiter Stellar address', 'arbiter')}
            <label className="wide">Terms hash<input value={f.termsHash} onChange={(e) => set('termsHash', e.target.value)} placeholder="64 character hex" /></label>
          </div>
          <Note>Create the campaign in the Stellar contract first with the CLI or MCP, then register it here. Miss the minimum: zero fee, full refunds.</Note>
        </>)}
        {step === 2 && (<>
          <h3>Delivery</h3>
          <div className="form-grid">
            {field('Ships by', 'shipsBy')}
            <label className="wide shipping-toggle"><input type="checkbox" checked={f.shippingOn} onChange={(e) => setF((p) => ({ ...p, shippingOn: e.target.checked }))} /> Charge shipping, locked with the product price. Off for digital goods or pickup.</label>
            {f.shippingOn && <>{field('Local (XLM)', 'shipLocal', 'number')}{field('Regional (XLM)', 'shipRegional', 'number')}{field('International (XLM)', 'shipInternational', 'number')}</>}
            <label className="wide">Official bio/post URL<input value={f.officialLinkUrl} onChange={(e) => set('officialLinkUrl', e.target.value)} placeholder="https://x.com/yourhandle/status/..." /></label>
          </div>
          <Note>Buyer addresses are encrypted in the buyer browser for you only. The official link proves the campaign is really yours.</Note>
        </>)}
        {step === 3 && (<>
          <h3>Review</h3>
          <div className="review-list">
            <div className="row"><span>Product</span><strong>{f.title}, {f.variant}</strong></div>
            <div className="row"><span>Price</span><strong>{f.price} XLM{f.shippingOn ? ` + shipping ${f.shipLocal}/${f.shipRegional}/${f.shipInternational}` : ', shipping off'}</strong></div>
            <div className="row"><span>Target</span><strong>{f.softUnits} to {f.hardUnits} units</strong></div>
            <div className="row"><span>Ships by</span><strong>{f.shipsBy || 'Not set'}</strong></div>
            <div className="row"><span>Fee</span><strong>2% on success, paid by seller</strong></div>
          </div>
          <Note>Your seller encryption public key is registered on save. The private key is derived in memory from Varial and never stored.</Note>
        </>)}
        <div className="wizard-actions">
          {step > 0 && <button type="button" className="btn" onClick={() => setStep(step - 1)}>Back</button>}
          <button className="btn btn-primary" type="submit" disabled={busy || !valid}>
            {busy ? 'Saving...' : step < 3 ? `Continue to ${steps[step + 1]}` : 'Save and open my preorder'}
          </button>
        </div>
      </form>
    </section>
  );
}
