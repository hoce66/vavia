import { useState } from 'react';
import { BackendRequired, HoodieCard, LivePanel, Stat, WalletButton, useWallet } from '../components/ui';
import { feeOf, fmt, productionOf, useStore } from '../lib/state';

export default function Campaign() {
  const { c } = useStore();
  const [variant, setVariant] = useState(0);
  const [qty, setQty] = useState(1);
  const wallet = useWallet();
  if (!c) return (
    <section className="section">
      <p className="eyebrow">Campaign</p>
      <h1 className="page-title">The example preorder</h1>
      <div className="split"><HoodieCard /><BackendRequired /></div>
    </section>
  );
  const v = c.variants[variant] || c.variants[0];
  return (
    <section className="section">
      <p className="eyebrow">Campaign</p>
      <h1 className="page-title">{wallet ? 'Fund it together.' : 'Look first. Connect to join.'}</h1>
      <div className="split">
        <HoodieCard />
        <div className="panel">
          <h3>{c.title}</h3>
          <p className="muted">{c.description}</p>
          <div className="identity-proof" aria-label="Creator identity verification">
            {c.identityVerified ? <span className="verified-badge">✓ Verified identity</span> : <span className="unverified-badge">Identity not verified yet</span>}
            {c.sellerIdentities.map((id) => <span className="official-handle" key={id.provider}>{id.provider === 'x' ? 'X' : id.provider[0].toUpperCase() + id.provider.slice(1)}: <strong>@{id.handle.replace(/^@/, '')}</strong></span>)}
            <span className={c.officialLinkStatus === 'confirmed' ? 'link-confirmed' : 'link-pending'}>
              {c.officialLinkStatus === 'confirmed' ? '✓ Campaign link confirmed in official bio/post' : c.officialLinkStatus === 'pending' ? 'Official bio/post link awaiting confirmation' : 'Official bio/post link not confirmed'}
            </span>
            {c.officialLinkUrl && <a href={c.officialLinkUrl} target="_blank" rel="noreferrer">Open official bio/post</a>}
          </div>
          <p className="muted"><strong>Know your creator first.</strong> Vavia provides the contract and tools. It does not run this campaign or guarantee the creator, product, quality, production, shipping, or promises made outside Vavia. Join only if you trust the creator, know them beyond this page, or have checked their public track record. Once production money is released, it cannot be pulled back.</p>
          {wallet && v ? (<>
            <div className="variant-list">
              {c.variants.map((x, i) => (
                <button key={x.name} className={`variant ${i === variant ? 'selected' : ''}`} onClick={() => setVariant(i)}>
                  <span>{x.name}<small>{x.claimed} / {x.quota} claimed</small></span><strong>{x.price} XLM</strong>
                </button>
              ))}
            </div>
            <div className="form-grid">
              <label>Quantity<input type="number" min={1} max={10} value={qty} onChange={(e) => setQty(Math.max(1, Number(e.target.value)))} /></label>
              <label>Total<input readOnly value={`${fmt(v.price * qty)} XLM`} /></label>
            </div>
            <p className="muted">Use the live panel below to review the on-chain campaign and sign with Varial. Vavia records your order details. It never holds your funds.</p>
          </>) : <WalletButton />}
          <div className="stats">
            <Stat label="Already preordered" value={`${c.units} units, ${c.buyers} buyers`} />
            <Stat label="Locked" value={`${fmt(c.raised)} XLM`} />
            <Stat label="Soft cap" value={`${fmt(c.softFunds)} XLM, ${c.softUnits} units`} />
            <Stat label="Hard cap" value={`${fmt(c.hardFunds)} XLM, ${c.hardUnits} units`} />
            <Stat label="Fee if funded" value={`${fmt(feeOf(c.raised))} XLM`} />
            <Stat label="Production release" value={`${fmt(productionOf(c.raised))} XLM`} />
          </div>
          <p className="muted">Phase: <strong>{c.phase}</strong>, Ships by {c.shipsBy} if funded.</p>
        </div>
      </div>
      {wallet && <LivePanel campaignId={c.id} variantId={variant} quantity={qty} />}
    </section>
  );
}
