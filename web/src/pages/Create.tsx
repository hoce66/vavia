import { useState } from 'react';
import { BackendRequired, go, useWallet } from '../components/ui';
import { apiPost } from '../lib/api';
import { deriveSellerKey } from '../lib/crypto';
import { useStore } from '../lib/state';

export default function Create() {
  const wallet = useWallet();
  const { backendToken, backendStatus, say, refresh } = useStore();
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    campaignId: 2, title: 'Orbit Hoodie, Batch 01', description: 'Heavyweight fleece, produced only if the group target is reached.',
    supplier: '', arbiter: '', price: 42, softUnits: 120, hardUnits: 180, variant: 'Midnight Navy',
    shipsBy: '', reviewDays: 7, termsHash: '',
  });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: ['campaignId','price','softUnits','hardUnits','reviewDays'].includes(k) ? Number(v) : v }));
  const field = (label: string, k: keyof typeof f, type = 'text') => (
    <label>{label}<input type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} /></label>
  );
  if (backendStatus !== 'ready' || !backendToken) return (
    <section className="section narrow"><p className="eyebrow">Seller</p><h1 className="page-title">Start a preorder.</h1><BackendRequired title="Backend login required to register a campaign" /></section>
  );
  return (
    <section className="section narrow">
      <p className="eyebrow">Seller · backend database</p><h1 className="page-title">Register a preorder.</h1>
      <p className="muted">Create the campaign in the Stellar contract first with the CLI or MCP, then register its public metadata here. Your seller encryption public key is registered too. The private key is derived in memory from Freighter and never stored.</p>
      <form className="panel" onSubmit={async (e) => {
        e.preventDefault();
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
            ships_by: f.shipsBy, review_days: f.reviewDays, phase: 'open',
            variants: [{ name: f.variant, price: f.price, quota: f.hardUnits, claimed: 0 }],
          });
          await refresh();
          say('Campaign metadata and seller encryption public key saved in the backend database.');
          go('/campaign');
        } catch (err) { say(err instanceof Error ? err.message : 'Could not register campaign.'); }
        finally { setBusy(false); }
      }}>
        <div className="form-grid">
          {field('On-chain campaign ID', 'campaignId', 'number')}{field('Product', 'title')}
          <label className="wide">Description<textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
          {field('Supplier Stellar address', 'supplier')}{field('Arbiter Stellar address', 'arbiter')}
          {field('Price (XLM)', 'price', 'number')}{field('Variant', 'variant')}
          {field('Minimum units', 'softUnits', 'number')}{field('Maximum units', 'hardUnits', 'number')}
          {field('Ships by', 'shipsBy')}{field('Dispute review days', 'reviewDays', 'number')}
          <label className="wide">Terms hash<input value={f.termsHash} onChange={(e) => set('termsHash', e.target.value)} placeholder="64 character hex" /></label>
        </div>
        <p className="muted">Fee 2.5% only on success, paid by the seller. Failed target: zero fee, full refunds. Buyer addresses are encrypted in the buyer browser for you only.</p>
        <button className="btn btn-primary btn-wide" type="submit" disabled={busy}>{busy ? 'Registering…' : 'Register campaign in backend'}</button>
      </form>
    </section>
  );
}
