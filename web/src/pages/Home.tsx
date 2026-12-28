import { useMemo, useState } from 'react';
import { HoodieCard, WalletButton, go, useWallet } from '../components/ui';
import { feeOf, fmt, productionOf } from '../lib/state';

function Simulator() {
  const [buyers, setBuyers] = useState(80);
  const [price, setPrice] = useState(120);
  const [target, setTarget] = useState(65);
  const raised = buyers * price;
  const reached = buyers >= target;
  const fee = reached ? feeOf(raised) : 0;
  const production = reached ? productionOf(raised) : 0;
  const final = reached ? raised - fee - production : 0;
  const pct = Math.min(100, Math.round((buyers / target) * 100));
  const bars = useMemo(() => [
    { label: 'Locked by buyers', value: raised, cls: 'bar-locked' },
    { label: reached ? 'Production release' : 'Refunded to buyers', value: reached ? production : raised, cls: 'bar-prod' },
    { label: 'Final release after delivery', value: final, cls: 'bar-final' },
    { label: 'Vavia fee 2.5% (seller side)', value: fee, cls: 'bar-fee' },
  ], [raised, reached, production, final, fee]);
  const max = Math.max(raised, 1);
  return (
    <section className="section">
      <p className="eyebrow"><span className="section-no">02</span> Try it, no wallet needed</p>
      <h2>Move the sliders. Watch the money.</h2>
      <div className="split">
        <div className="panel sim">
          <label>Buyers <strong>{buyers}</strong>
            <input type="range" min={0} max={160} value={buyers} onChange={(e) => setBuyers(Number(e.target.value))} />
          </label>
          <label>Price per piece <strong>{price} XLM</strong>
            <input type="range" min={20} max={300} step={10} value={price} onChange={(e) => setPrice(Number(e.target.value))} />
          </label>
          <label>Minimum target <strong>{target} buyers</strong>
            <input type="range" min={10} max={150} step={5} value={target} onChange={(e) => setTarget(Number(e.target.value))} />
          </label>
          <div className="rail" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="rail-fill" style={{ width: `${pct}%` }} />
          </div>
          <p className={reached ? 'receipt' : 'warn-box'}>
            {reached
              ? `Target reached: ${fmt(raised)} XLM unlocks in stages.`
              : `Target missed: all ${fmt(raised)} XLM refunds. Fee zero.`}
          </p>
        </div>
        <div className="panel">
          {bars.map((b) => (
            <div className="money-row" key={b.label}>
              <div className="money-meta"><span>{b.label}</span><strong>{fmt(b.value)} XLM</strong></div>
              <div className="money-rail"><div className={`money-fill ${b.cls}`} style={{ width: `${Math.round((b.value / max) * 100)}%` }} /></div>
            </div>
          ))}
          <p className="muted">Production share shown at 60% of net. Sellers pick 10% to 70% when creating, locked before the first buyer pays.</p>
        </div>
      </div>
    </section>
  );
}


export default function Home() {
  const wallet = useWallet();
  return (<>
    <section className="hero">
      <div className="hero-copy">
        <p className="eyebrow">Group preorder escrow on Stellar</p>
        <h1>Preorder together.<br /><em>Nobody pays alone.</em></h1>
        <p className="lede">Fund production together. If the target fails, everyone gets their money back.</p>
        <div className="btn-row">
          {wallet
            ? <button className="btn btn-primary magnetic" onClick={() => go('/seller')}>Open your dashboard</button>
            : <WalletButton />}
          <button className="btn magnetic" onClick={() => go('/campaign')}>Preview a campaign</button>
        </div>
        <div className="sticker-stats" aria-label="Vavia terms at a glance">
          <div className="sticker-stat s-refund"><strong>100%</strong><span>refund if it fails</span></div>
          <div className="sticker-stat s-split"><strong>60/40</strong><span>production, then delivery</span></div>
          <div className="sticker-stat s-fee"><strong>2.5%</strong><span>fee, success only</span></div>
        </div>
      </div>
      <div className="hero-visual">
        <HoodieCard compact peek />
      </div>
    </section>
    <div className="band band-sim">
    <Simulator />
    </div>
    <div className="band band-path">
    <section className="section">
      <p className="eyebrow"><span className="section-no">03</span> The path</p>
      <h2>Four moves. No personal account in the middle.</h2>
      <div className="path-grid">
        {[
          ['1', 'Seller sets terms', 'Price, variants, target, deadline. Locked at first payment.'],
          ['2', 'Buyers lock funds', 'Money sits in the contract, not with the seller.'],
          ['3', 'Target decides', 'Reached: production releases. Missed: full refunds.'],
          ['4', 'Delivery closes it', 'Confirm receipt, or the review window releases the rest.'],
        ].map(([n, t, d]) => (
          <article className="path-card" key={n}><span className="step-n">{n}</span><h3>{t}</h3><p className="muted">{d}</p></article>
        ))}
      </div>
    </section>
    </div>
    <div className="band band-creator">
    <section className="section split">
      <div>
        <p className="eyebrow"><span className="section-no">04</span> For creators and communities</p>
        <h2>One link. One target. Your buyers, your campaign.</h2>
        <p className="muted">Sellers share their own campaign link with their own community. Vavia is the escrow rail and campaign tool, not a marketplace.</p>
        <p className="muted"><strong>Know your creator first.</strong> Vavia provides the contract and tools. It does not run campaigns or vouch for creators, products, quality, production, shipping, or promises made outside Vavia. Join only if you trust the creator, know them beyond this page, or have checked a real track record on their social channels. Once production money is released, the contract cannot pull it back.</p>
        <div className="privacy-chips">
          <span>Address off-chain</span><span>Tracking buyer-only</span><span>Owner sees public data only</span><span>Agents read-only by default</span>
        </div>
        <div className="btn-row">
          <button className="btn magnetic" onClick={() => go('/how')}>How it works</button>
          <button className="btn magnetic" onClick={() => go('/create')}>Start your preorder</button>
        </div>
      </div>
      <div className="final-cta">
        <p className="eyebrow">Ready when your group is</p>
        <h3>Connect once. Set the target. Share one link.</h3>
        <p className="muted">Your buyers lock funds in the contract. You make the product only when the target is real.</p>
        <div className="btn-row">
          {wallet
            ? <button className="btn btn-primary magnetic" onClick={() => go('/seller')}>Open your dashboard</button>
            : <WalletButton />}
          <button className="btn magnetic" onClick={() => go('/create')}>Create a campaign</button>
        </div>
        <p className="muted small">Testnet first. Nothing is signed by connecting.</p>
      </div>
    </section>
    </div>
  </>);
}
