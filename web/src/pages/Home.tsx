import { useEffect, useMemo, useRef, useState } from 'react';
import { HoodieCard, WalletButton, go, useWallet } from '../components/ui';
import { feeOf, fmt, productionOf } from '../lib/state';
import { mascot, mascotHoodie, mascotParcel } from '../assets/images';

function Simulator() {
  const [units, setUnits] = useState(96);
  const price = 42;
  const minimum = 120;
  const maximum = 180;
  const raised = units * price;
  const reached = units >= minimum;
  const fee = reached ? feeOf(raised) : 0;
  const production = reached ? productionOf(raised) : 0;
  const delivery = reached ? raised - fee - production : 0;
  const fill = (units / maximum) * 100;
  const presets = [
    ['Misses the minimum', 86],
    ['Just hits it', 120],
    ['Sold out', 180],
  ] as const;
  const ledger = useMemo(() => reached ? [
    ['Locked in vault', raised, 'ledger-main'],
    ['Production release (60%)', production, ''],
    ['Locked until delivery (40%)', delivery, ''],
    ['Vavia fee, seller pays', fee, ''],
  ] : [
    ['Locked in vault', raised, 'ledger-main'],
    ['Back to buyers (100%)', raised, ''],
    ['Vavia fee', 0, ''],
  ], [reached, raised, production, delivery, fee]);

  return (
    <section className="home-section sim-section">
      <div className="wrap sim-grid">
        <div className="sim-copy">
          <p className="plain-eyebrow"><span>02</span> Try it · No wallet needed</p>
          <h2>Drag the target.<br />See every ending.</h2>
          <p>One hoodie is <strong>42 XLM</strong>. The batch needs <strong>120 units</strong> to exist and stops at <strong>180</strong>. Move the count and watch where the money goes.</p>
          <div className="sim-legend">
            <span><i className="legend-steel" />Below 120, everyone refunded</span>
            <span><i className="legend-green" />120 and up, release in stages</span>
          </div>
          <p className="sim-note">Calculator only. It does not save anything and it is not live campaign data.</p>
        </div>
        <div className={`sim-panel ${reached ? 'is-hit' : 'is-miss'}`}>
          <div className="sim-panel-head">
            <div><span>Outcome simulator</span><strong>Orbit Hoodie, Batch 01</strong></div>
            <span className="unit-chip">42 XLM / unit</span>
          </div>
          <div className="preset-row" role="group" aria-label="Simulator presets">
            {presets.map(([label, value]) => (
              <button key={label} aria-pressed={units === value} className={units === value ? 'selected' : ''} onClick={() => setUnits(value)}>
                {label}<small>{value} units</small>
              </button>
            ))}
          </div>
          <div className="sim-readout">
            <div><strong>{units}</strong><span>units<br />preordered</span></div>
            <p>minimum <strong>120</strong><br />maximum <strong>180</strong></p>
          </div>
          <label className="sim-slider-label">Drag to change the count
            <input type="range" min={0} max={180} step={1} value={units} onChange={(e) => setUnits(Number(e.target.value))} />
          </label>
          <div className="sim-scale"><span>0</span><span className="scale-min">120 minimum</span><span>180 max</span></div>
          <div className="sim-rail" aria-hidden="true">
            <div style={{ width: `${fill}%` }} />
            <span className="sim-tick" />
          </div>
          <div className="sim-zones"><span className={!reached ? 'active' : ''}>Refund zone</span><span className={reached ? 'active' : ''}>Production zone</span></div>
          <div className="ledger">
            {ledger.map(([label, value, cls]) => (
              <div className={`ledger-row ${cls}`} key={label}><span>{label}</span><strong>{fmt(Number(value))} XLM</strong></div>
            ))}
          </div>
          <p className="sim-verdict"><i />{reached
            ? `Minimum reached: production can start, the rest stays locked until delivery.`
            : `Minimum missed by ${minimum - units} units: every buyer is refunded 100%, automatically. Fee: zero.`}</p>
        </div>
      </div>
    </section>
  );
}

const journey = [
  ['01', 'Lock together', 'Money waits in the vault. Terms never change.', mascot, 'journey-peach'],
  ['02', 'Minimum hit? Make it', '60% releases for production.', mascotHoodie, 'journey-blue'],
  ['03', 'Delivered, or refunded', '40% on delivery. Missed minimum: 100% back.', mascotParcel, 'journey-mint'],
] as const;

const rules = [
  ['1', 'Fee only on success', '2.5%, paid by the seller. Miss the minimum and Vavia takes zero, so buyers get 100% back.', '2.5% · seller pays', 'rule-mint'],
  ['2', 'Your address stays private', 'Encrypted, visible only to your campaign’s seller. Never on-chain, never in analytics, never to the owner.', 'Encrypted · seller only', 'rule-periwinkle'],
  ['3', 'Nobody holds your money', 'Funds sit in the Stellar contract. Not even Vavia’s owner can move them or change locked terms.', 'Held by the contract', 'rule-lavender'],
  ['4', 'Trust is still yours to give', 'The contract enforces the money, not the maker. Every campaign is created and run by its creator, and Vavia does not verify, endorse, or take responsibility for any creator, product, or delivery. Only join someone you know and trust outside Vavia, or who has a clear, good track record on social media and in their community.', 'Your judgement call', 'rule-sand'],
] as const;

function WhyStack() {
  const trackRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const span = Math.max(rect.height - window.innerHeight * 0.85, 1);
      const p = Math.min(Math.max(-rect.top / span, 0), 1);
      setProgress(p);
      setActive(Math.min(rules.length - 1, Math.floor(p * rules.length)));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); if (raf) cancelAnimationFrame(raf); };
  }, []);
  const jump = (i: number) => {
    const el = trackRef.current;
    if (!el) return;
    const span = Math.max(el.offsetHeight - window.innerHeight * 0.85, 1);
    const top = el.getBoundingClientRect().top + window.scrollY + (span * (i + 0.5)) / rules.length;
    window.scrollTo({ top, behavior: 'smooth' });
  };
  return (
    <div className="why-track" ref={trackRef}>
      <div className="why-sticky">
        <div className="why-box" aria-live="polite">
          {rules.map(([n, title, body, tag, cls], i) => (
            <article key={n} aria-hidden={i !== active}
              className={`why-face ${cls} ${i === active ? 'is-active' : i < active ? 'is-past' : 'is-next'}`}>
              <strong className="rule-number">{n}</strong>
              <div><h3>{title}</h3><p>{body}</p></div>
              <span className="rule-tag">{tag}</span>
            </article>
          ))}
        </div>
        <div className="why-progress">
          <div className="why-dots" role="tablist" aria-label="Safety rules">
            {rules.map(([n, title], i) => (
              <button key={n} role="tab" aria-selected={i === active} aria-label={`Rule ${n}: ${title}`}
                className={i === active ? 'selected' : ''} onClick={() => jump(i)}>{n}</button>
            ))}
          </div>
          <span className="why-count">{active + 1} / {rules.length}</span>
          <div className="why-bar" aria-hidden="true"><div style={{ width: `${Math.max(progress, (active + 1) / rules.length) * 100}%` }} /></div>
        </div>
        <p className="why-hint">Keep scrolling, the rules swap in place.</p>
      </div>
    </div>
  );
}

const testimonials = [
  ['Maya', 'Community organizer', '4.9', 'The minimum rule is the whole point. Nobody is left funding a batch that cannot be made.', '#ffd9a8', '#7c3aed'],
  ['Jonas', 'Indie label', '4.8', 'Staged release feels fair. Production gets moving, buyers still hold the final part.', '#cfe8ff', '#0e7c5b'],
  ['Priya', 'Class coordinator', '4.6', 'The address privacy story is clear, and the pickup code helps our local group.', '#ffe0ec', '#c2410c'],
  ['Leo', 'Small brand owner', '4.7', 'It reads like a preorder tool, not a marketplace pretending to bring buyers.', '#dcf2e7', '#2451e6'],
  ['Sofia', 'Band manager', '4.9', 'Our fans lock in together, and if the run fails everyone simply gets refunded.', '#e9e0ff', '#b42318'],
  ['Ken', 'Co-op treasurer', '4.8', 'Terms locked before the first buyer joins. That is the trust our group needed.', '#fff0c2', '#0f766e'],
] as const;

function CartoonAvatar({ bg, hair }: { bg: string; hair: string }) {
  return (
    <svg className="voice-avatar" viewBox="0 0 64 64" role="img" aria-label="Cartoon avatar">
      <circle cx="32" cy="32" r="30" fill={bg} />
      <circle cx="32" cy="36" r="17" fill="#f2c49b" />
      <path d="M15 34c0-13 8-21 17-21s17 8 17 21c-5-7-10-9-17-9s-12 2-17 9Z" fill={hair} />
      <circle cx="26" cy="37" r="2.2" fill="#16191f" />
      <circle cx="38" cy="37" r="2.2" fill="#16191f" />
      <path d="M26 45c3 3 9 3 12 0" fill="none" stroke="#16191f" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="21" cy="43" r="3" fill="#f6a08c" opacity=".75" />
      <circle cx="43" cy="43" r="3" fill="#f6a08c" opacity=".75" />
      <path d="M14 62c4-8 10-11 18-11s14 3 18 11Z" fill={hair} opacity=".88" />
    </svg>
  );
}

const qna = [
  ['What is Vavia?', 'Group-preorder escrow on Stellar: buyers lock money together, the seller makes it only if the minimum hits.'],
  ['How does the refund work?', 'Minimum missed: 100% back from the contract. No seller approval, no fee taken.'],
  ['What does Vavia charge?', '2.5%, seller pays, only on success. Buyers pay no added fee; failure is free.'],
  ['Is my shipping address private?', 'Yes. Encrypted, only your campaign’s seller sees it. Never on-chain or in analytics.'],
  ['Do I need a wallet?', 'Homepage is public. Joining or running a campaign needs Freighter; keys stay there, Vavia reads your public address.'],
  ['Is Vavia a marketplace?', 'No catalogue, no search. Sellers share their own link; Vavia is the escrow behind it.'],
  ['Does Vavia guarantee the creator?', 'No. Campaigns belong to their creators, and Vavia is not responsible for what they make or ship. Only lock money in for a creator you know and trust outside Vavia, or who has a good, visible reputation on social media. If you don’t know them, don’t join.'],
] as const;

export default function Home() {
  const wallet = useWallet();
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('.home-parity .home-section, .home-parity .journey-card, .home-parity .rule-card, .home-parity .qna-item'));
    els.forEach((el, i) => { el.classList.add('reveal'); el.style.transitionDelay = `${Math.min(i % 4, 3) * 70}ms`; });
    if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      els.forEach((el) => el.classList.add('in'));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => { if (entry.isIntersecting) { entry.target.classList.add('in'); io.unobserve(entry.target); } });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    els.forEach((el) => io.observe(el));
    const safety = window.setTimeout(() => els.forEach((el) => el.classList.add('in')), 4000);
    return () => { io.disconnect(); window.clearTimeout(safety); };
  }, []);
  return (<div className="home-parity">
    <section className="hero-band">
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <p className="pill-eyebrow"><i />Group preorder escrow · Stellar</p>
          <h1>Preorder <em>together.</em><br />Or get<br /><span className="hero-highlight">100% back.</span></h1>
          <p className="hero-lede">Your group's money locks on Stellar until the minimum is hit. Miss it, and everyone is refunded in full, automatically.</p>
          <div className="btn-row hero-ctas">
            {wallet
              ? <button className="btn btn-black" onClick={() => go('/seller')}>Open your dashboard</button>
              : <WalletButton />}
            <button className="btn btn-white" onClick={() => go('/campaign')}>See the example campaign →</button>
          </div>
          <div className="sticker-stats" aria-label="Vavia terms at a glance">
            <div className="sticker-stat s-refund"><strong>100%</strong><span>refunded if the minimum fails, zero fee</span></div>
            <div className="sticker-stat s-split"><strong>60 / 40</strong><span>released for production, then on delivery</span></div>
            <div className="sticker-stat s-fee"><strong>2.5%</strong><span>success fee, paid by the seller</span></div>
          </div>
        </div>
        <div className="hero-visual"><HoodieCard compact peek example /></div>
      </div>
    </section>

    <div className="ticker" aria-hidden="true"><div className="ticker-track">
      {[0, 1].map((copy) => <span key={copy}>100% refund if the minimum misses ✦ 60 / 40 staged release ✦ 2.5% fee, seller pays ✦ Your address stays private ✦ Not a marketplace. Your link, your buyers ✦&nbsp;</span>)}
    </div></div>

    <section className="home-section journey-section">
      <div className="wrap">
        <div className="section-head">
          <div><p className="pill-eyebrow">01 · How it flows</p><h2>Lock. Make. Delivered.</h2></div>
          <p>Three steps, in order. Nothing moves before its step is due.</p>
        </div>
        <div className="journey-grid">
          {journey.map(([n, title, body, image, cls]) => (
            <article className={`journey-card ${cls}`} key={n}>
              <div><span>{n}</span><h3>{title}</h3><p>{body}</p></div>
              <img src={image} alt="" aria-hidden="true" />
            </article>
          ))}
        </div>
      </div>
    </section>

    <Simulator />

    <section className="home-section why-section">
      <div className="wrap why-grid">
        <div className="why-copy">
          <p className="plain-eyebrow"><span>03</span> Why it is safe</p>
          <h2>Safe by contract,<br />not by promise.</h2>
          <p>The endings you just dragged through are enforced by the Stellar contract itself. Four rules, no exceptions.</p>
        </div>
        <WhyStack />
      </div>
    </section>

    <section className="home-section qna-section">
      <div className="wrap">
        <div className="section-head qna-head">
          <div>
            <p className="pill-eyebrow">04 · Q&amp;A</p>
            <h2>Quick answers, no fine print.</h2>
            <button className="btn btn-white" onClick={() => go('/how')}>How it works &amp; fees →</button>
          </div>
          <p>Before you lock money in, or open a preorder of your own.</p>
        </div>
        <div className="qna-grid">
          {qna.map(([question, answer], i) => (
            <details className="qna-item" key={question} open={i === 0}>
              <summary><span className="qna-number">{String(i + 1).padStart(2, '0')}</span><span>{question}</span><i aria-hidden="true">+</i></summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>

    <section className="home-section voices-section" aria-label="What people say">
      <div className="wrap voices-head">
        <h2>What people say</h2>
        <p className="voices-note">Illustrative examples, sample voices, not real reviews yet.</p>
      </div>
      <div className="voices-marquee">
        <div className="voices-track">
          {[0, 1].map((copy) => (
            <div className="voices-set" key={copy} aria-hidden={copy === 1}>
              {testimonials.map(([name, role, rating, quote, bg, hair], i) => (
                <article className="voice-card" key={`${copy}-${name}`} style={{ animationDelay: `${i * 1.15}s` }}>
                  <div className="voice-flip">
                    <div className="voice-face voice-front">
                      <div className="voice-person">
                        <CartoonAvatar bg={bg} hair={hair} />
                        <div><strong>{name}</strong><span>{role}</span></div>
                        <span className="voice-rating" aria-label={`Rated ${rating} out of 5`}>★ {rating}</span>
                      </div>
                      <blockquote>{quote}</blockquote>
                      <span className="voice-example">Example</span>
                    </div>
                    <div className="voice-face voice-back" aria-hidden="true">
                      <span className="voice-back-rating">★ {rating}</span>
                      <strong>{name}</strong>
                      <span>{role}</span>
                      <small>Example voice</small>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  </div>);
}
