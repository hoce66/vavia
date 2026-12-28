import { useMemo, useState } from 'react';
import { HoodieCard, Mascot, WalletButton, go, useWallet } from '../components/ui';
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
      <p className="eyebrow">Try it · no wallet needed</p>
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
          {reached && <Mascot pose="celebrate" className="sim-mascot" />}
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

const ticker = ['Target locked', '100% refund if it fails', 'Fee 2.5% success only', 'Address never on-chain', 'No admin can move funds', 'Staged release', 'Arbiter for the remainder'];

export default function Home() {
  const wallet = useWallet();
  const [par, setPar] = useState({ x: 0, y: 0 });
  return (<>
    <section className="hero">
      <div className="hero-copy">
        <p className="eyebrow">Group preorder escrow on Stellar</p>
        <h1>Preorder together.<br /><em>Nobody pays alone.</em></h1>
        <p className="lede">Buyers fund production together. Money stays locked until the target is met, then releases in stages. Miss the target, everyone is refunded in full.</p>
        <div className="btn-row">
          {wallet
            ? <button className="btn btn-primary magnetic" onClick={() => go('/seller')}>Open your dashboard</button>
            : <WalletButton />}
          <button className="btn magnetic" onClick={() => go('/campaign')}>Preview a campaign</button>
        </div>
        <div className="proof-row">
          <span>2.5% fee, success only</span><span>100% refund if it fails</span><span>No admin can move funds</span>
        </div>
      </div>
      <div className="hero-visual breakout-zone"
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setPar({ x: ((e.clientX - r.left) / r.width - 0.5) * 14, y: ((e.clientY - r.top) / r.height - 0.5) * 10 });
        }}
        onMouseLeave={() => setPar({ x: 0, y: 0 })}>
        <div className="hero-card" style={{ transform: `translate(${par.x * -0.4}px, ${par.y * -0.4}px)` }}>
          <p className="eyebrow">Batch 02</p>
          <strong>Community Hoodie</strong>
          <div className="rail"><div className="rail-fill" style={{ width: '82%' }} /></div>
          <span className="muted">81 / 65 units · target passed</span>
        </div>
        <div className="breakout-mascot" style={{ transform: `translate(${par.x}px, ${par.y}px)` }}>
          <Mascot pose="guard" />
        </div>
        <span className="float-chip fc1">Target locked</span>
        <span className="float-chip fc2">Refund ready</span>
      </div>
    </section>
    <div className="ticker" aria-hidden="true">
      <div className="ticker-track">{[...ticker, ...ticker].map((t, i) => <span key={i}>{t}</span>)}</div>
    </div>
    <div className="band">
    <Simulator />
    <section className="section">
      <p className="eyebrow">The path</p>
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
    <section className="section split">
      <div>
        <p className="eyebrow">For creators and communities</p>
        <h2>One link. One target. Your buyers, your campaign.</h2>
        <p className="muted">Sellers share their own campaign link with their own community. Vavia is the escrow rail and campaign tool, not a marketplace.</p>
        <div className="privacy-chips">
          <span>Address off-chain</span><span>Tracking buyer-only</span><span>Owner sees public data only</span><span>Agents read-only by default</span>
        </div>
        <div className="btn-row">
          <button className="btn magnetic" onClick={() => go('/how')}>How it works</button>
          <button className="btn magnetic" onClick={() => go('/create')}>Start your preorder</button>
        </div>
      </div>
      <HoodieCard compact />
    </section>
    </div>
  </>);
}
