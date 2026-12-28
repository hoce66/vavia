import { useState } from 'react';
import { HoodieCard, LivePanel, Mascot, Stat, WalletButton, useWallet } from '../components/ui';
import { feeOf, fmt, productionOf, useStore } from '../lib/state';
export default function Campaign() {
  const { c, contribute, simulate } = useStore();
  const [variant, setVariant] = useState(1);
  const [qty, setQty] = useState(1);
  const v = c.variants[variant];
  const wallet = useWallet();
  if (!wallet) return (<section className="section">
    <p className="eyebrow">Campaign preview · public</p>
    <h1 className="page-title">Look first. Connect to join.</h1>
    <div className="split">
      <HoodieCard />
      <div className="panel">
        <h3>{c.title}</h3>
        <p className="muted">Preview only. Variants, contribution, and live signing open after Freighter connects on Stellar Testnet.</p>
        <p className="muted"><strong>Before you join:</strong> Vavia provides the contract and tools, not the product. It is not responsible for the creator, product quality, production, shipping, or promises made elsewhere. Only join a creator you trust, know outside Vavia, or can verify through a solid public track record. Production funds already released cannot be pulled back.</p>
        <div className="stats">
          <Stat label="Soft cap" value={`${fmt(c.softFunds)} XLM · ${c.softUnits} units`} />
          <Stat label="Hard cap" value={`${fmt(c.hardFunds)} XLM · ${c.hardUnits} units`} />
          <Stat label="Fee if funded" value="2.5%, seller side" />
          <Stat label="If it fails" value="100% refund, fee zero" />
        </div>
        <div className="preview-foot"><WalletButton /><Mascot pose="hoodie" className="preview-mascot" /></div>
      </div>
    </div>
  </section>);
  return (<section className="section">
    <p className="eyebrow">Campaign · demo data</p>
    <h1 className="page-title">Fund it together.</h1>
    <div className="split">
      <HoodieCard />
      <div className="panel">
        <h3>Choose a variant</h3>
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
        <p className="muted"><strong>Know your creator first.</strong> Vavia does not run this campaign or guarantee the product, quality, production, shipping, or promises made outside Vavia. Join only if you trust the creator, know them beyond this page, or have checked their public track record. Once production money is released, it cannot be pulled back.</p>
        <button className="btn btn-primary btn-wide" onClick={() => contribute(variant, qty)}>Preorder {qty} × {v.name}</button>
        {c.receipt && <p className="receipt">{c.receipt}</p>}
        <p className="muted">If the soft cap is missed, claim back 100% of principal. Vavia fee is zero on failure.</p>
        <div className="stats">
          <Stat label="Soft cap" value={`${fmt(c.softFunds)} XLM · ${c.softUnits} units`} />
          <Stat label="Hard cap" value={`${fmt(c.hardFunds)} XLM · ${c.hardUnits} units`} />
          <Stat label="Fee if funded" value={`${fmt(feeOf(c.raised))} XLM`} />
          <Stat label="Production release" value={`${fmt(productionOf(c.raised))} XLM`} />
        </div>
        <div className="btn-row">
          <button className="btn" onClick={() => simulate(true)}>Simulate target reached</button>
          <button className="btn" onClick={() => simulate(false)}>Simulate target missed</button>
        </div>
        <p className="muted">Phase: <strong>{c.phase}</strong> · Ships by {c.shipsBy} if funded.</p>
      </div>
    </div>
    <LivePanel />
  </section>);
}
