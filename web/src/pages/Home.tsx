import { useEffect, useMemo, useRef, useState } from 'react';
import { HoodieCard, WalletButton, go, useWallet } from '../components/ui';
import { mascotWaving, mascotPointing, mascotParcel } from '../assets/mascots';
import { feeOf, fmt, productionOf } from '../lib/state';

function Wave({ text, offset = 0 }: { text: string; offset?: number }) {
  let index = offset;
  return <>{text.split(' ').map((word, w, words) => {
    const start = index;
    index += word.length + 1;
    return (
      <span key={w}>
        <span className="wave-word">{[...word].map((ch, i) => (
          <span key={i} className="wave-letter" style={{ animationDelay: `${(start + i) * 45}ms` }}>{ch}</span>
        ))}</span>
        {w < words.length - 1 ? ' ' : null}
      </span>
    );
  })}</>;
}

const simColours = [
  ['Midnight Navy', '#1d2a4a'],
  ['Bone', '#e8e0cf'],
  ['Moss', '#5c6b4c'],
  ['Clay', '#b4654a'],
  ['Stone', '#9aa0a3'],
  ['Ink Black', '#191b1e'],
] as const;
const simSizes = [['S', 40], ['M', 42], ['L', 44], ['XL', 46], ['2XL', 48]] as const;
const simZones = [['Local', 3], ['Regional', 5], ['International', 9]] as const;
const simPrints = [
  ['Screen print', '2 colours'],
  ['Digital print', 'full colour'],
  ['Embroidery', 'stitched chest'],
] as const;

function Simulator() {
  const [units, setUnits] = useState(96);
  const [colour, setColour] = useState<string>(simColours[0][0]);
  const [size, setSize] = useState<string>('M');
  const [printFinish, setPrintFinish] = useState<string>(simPrints[1][0]);
  const [shippingOn, setShippingOn] = useState(false);
  const [zone, setZone] = useState<string>(simZones[1][0]);
  const price = simSizes.find(([s]) => s === size)?.[1] ?? 42;
  const minimum = 120;
  const maximum = 180;
  const shipping = shippingOn ? (simZones.find(([z]) => z === zone)?.[1] ?? 0) : 0;
  const unitTotal = price + shipping;
  const raised = units * unitTotal;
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
    ['Locked by the contract', raised, 'ledger-main'],
    ['Production release (60%)', production, ''],
    ['Locked until delivery (40%)', delivery, ''],
    ['Vavia fee, seller pays', fee, ''],
  ] : [
    ['Locked by the contract', raised, 'ledger-main'],
    ['Back to buyers (100%)', raised, ''],
    ['Vavia fee', 0, ''],
  ], [reached, raised, production, delivery, fee]);

  return (
    <section className="home-section sim-section">
      <div className="wrap sim-grid">
        <div className="sim-copy">
          <p className="plain-eyebrow"><span>02</span> Try it, No wallet needed</p>
          <h2>Drag the target.<br />See every ending.</h2>
          <p>Size {size} is <strong>{price} XLM</strong>, larger sizes cost a little more. The batch needs <strong>120 units</strong> to exist and stops at <strong>180</strong>. Move the count and watch where the money goes.</p>
          <div className="sim-legend">
            <span><i className="legend-steel" />Below 120, everyone refunded</span>
            <span><i className="legend-green" />120 and up, release in stages</span>
          </div>
          <p className="sim-note">Calculator only. It does not save anything and it is not live campaign data.</p>
        </div>
        <div className={`sim-panel ${reached ? 'is-hit' : 'is-miss'}`}>
          <div className="print-strip" aria-hidden="true">
            <i className="dot-c" /><i className="dot-m" /><i className="dot-y" /><i className="dot-k" />
            <span>Print proof, Batch 01</span>
          </div>
          <div className="sim-panel-head">
            <div><span>Outcome simulator</span><strong>Orbit Hoodie, Batch 01</strong></div>
            <span className="unit-chip">{unitTotal} XLM / unit locked</span>
          </div>
          <div className="sim-variants">
            <div className="variant-block">
              <span className="variant-label">Colour <strong>{colour}</strong></span>
              <div className="swatch-row" role="group" aria-label="Hoodie colour">
                {simColours.map(([name, hex]) => (
                  <button key={name} type="button" title={name} aria-label={name} aria-pressed={colour === name}
                    className={colour === name ? 'selected' : ''} style={{ background: hex }}
                    onClick={() => setColour(name)} />
                ))}
              </div>
            </div>
            <div className="variant-block">
              <span className="variant-label">Size <strong>{size}</strong></span>
              <div className="chip-row" role="group" aria-label="Hoodie size">
                {simSizes.map(([s, sizePrice]) => (
                  <button key={s} type="button" aria-pressed={size === s}
                    className={size === s ? 'selected' : ''} onClick={() => setSize(s)}>{s}<small>{sizePrice} XLM</small></button>
                ))}
              </div>
            </div>
            <div className="variant-block variant-print">
              <span className="variant-label">Print finish <strong>{printFinish}</strong></span>
              <div className="chip-row print-row" role="group" aria-label="Print finish">
                {simPrints.map(([name, note]) => (
                  <button key={name} type="button" aria-pressed={printFinish === name}
                    className={printFinish === name ? 'selected' : ''} onClick={() => setPrintFinish(name)}>
                    {name}<small>{note}</small>
                  </button>
                ))}
              </div>
            </div>
          <div className="variant-block variant-print">
              <span className="variant-label">Shipping <strong>{shippingOn ? zone : 'Off'}</strong></span>
              <div className="chip-row shipping-row" role="group" aria-label="Shipping zone">
                <button type="button" aria-pressed={!shippingOn} className={!shippingOn ? 'selected' : ''} onClick={() => setShippingOn(false)}>Off<small>pickup / included</small></button>
                {simZones.map(([z, zPrice]) => (
                  <button key={z} type="button" aria-pressed={shippingOn && zone === z} className={shippingOn && zone === z ? 'selected' : ''} onClick={() => { setShippingOn(true); setZone(z); }}>{z}<small>+{zPrice} XLM</small></button>
                ))}
              </div>
            </div>
          </div>
          <p className="variant-summary">Your pick: <strong>{colour}, {size}, {printFinish}</strong><span>{price} XLM product{shippingOn ? ` + ${shipping} XLM ${zone} shipping` : ', shipping off'} = {unitTotal} XLM locked per unit.</span></p>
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
  ['01', 'Share the link', 'Buyers pick a variant and lock in from the campaign page.', mascotWaving, 'journey-peach'],
  ['02', 'Watch it fill', 'Progress, buyers, and the deadline stay visible while the batch forms.', mascotPointing, 'journey-blue'],
  ['03', 'Track the parcel', 'The seller adds carrier details privately for each buyer.', mascotParcel, 'journey-mint'],
] as const;

const rules = [
  ['1', 'No success, no fee', 'Vavia earns only when a campaign reaches its minimum. A failed batch costs the seller nothing.', 'Success only', 'rule-mint'],
  ['2', 'Your address stays private', 'Encrypted, and only the seller of your campaign can open it. It is never published or used for analytics, and the owner cannot read it.', 'Seller-only access', 'rule-periwinkle'],
  ['3', 'Nobody holds your money', 'Funds sit in the Stellar contract. The owner of Vavia cannot move them or change locked terms either.', 'Contract enforced', 'rule-lavender'],
  ['4', 'Trust is still yours to give', 'The contract enforces the money, not the maker. Every campaign is created and run by its creator, and Vavia does not verify, endorse, or take responsibility for any creator, product, or delivery. Only join someone you know and trust outside Vavia, or who has a clear, good track record on social media and in their community.', 'Check the creator', 'rule-sand'],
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
      const stage = el.firstElementChild?.getBoundingClientRect().height ?? window.innerHeight;
      const span = Math.max(rect.height - stage, 1);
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
    const stage = el.firstElementChild?.getBoundingClientRect().height ?? window.innerHeight;
    const span = Math.max(el.offsetHeight - stage, 1);
    const top = el.getBoundingClientRect().top + window.scrollY + (span * (i + 0.5)) / rules.length;
    window.scrollTo({ top, behavior: 'smooth' });
  };
  return (
    <div className="why-track" ref={trackRef}>
      <div className="why-sticky">
        <div className="why-copy">
          <p className="plain-eyebrow"><span>03</span> Why it is safe</p>
          <h2>Safe by contract,<br />not by promise.</h2>
          <p className="why-lede">Four guardrails sit behind every campaign, before and after the minimum.</p>
        </div>
        <div className="why-main">
        <div className={`why-box why-box-${active}`} aria-live="polite">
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
    </div>
  );
}

const testimonials = [
  ['Maya', 'Community organizer', '4.9', 'Our class could see the batch filling before anyone paid for printing.', '#ffd9a8', '#7c3aed'],
  ['Jonas', 'Indie label', '4.8', 'Variants and stock were clear, so the pressing run did not turn into a spreadsheet mess.', '#cfe8ff', '#0e7c5b'],
  ['Priya', 'Class coordinator', '4.6', 'Pickup codes made local handover simple for students without sharing home addresses.', '#ffe0ec', '#c2410c'],
  ['Leo', 'Small brand owner', '4.7', 'I brought my own audience with one link and kept the campaign terms fixed.', '#dcf2e7', '#2451e6'],
  ['Sofia', 'Band manager', '4.9', 'Fans could follow the deadline and progress without asking us for updates every day.', '#e9e0ff', '#b42318'],
  ['Ken', 'Co-op treasurer', '4.8', 'The co-op treasurer could show members exactly where the money was waiting.', '#fff0c2', '#0f766e'],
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
  ['Can buyers choose variants?', 'Yes. Campaigns can offer sizes, colours, or editions, each with its own stock limit.'],
  ['What does Vavia charge?', '2% of a successful campaign, paid by the seller. If the minimum fails, the fee is zero and buyers are refunded in full.'],
  ['Can the seller change the terms later?', 'Price, targets, deadline, fee, and destination wallets lock before the first buyer joins.'],
  ['How does tracking work?', 'The seller enters the carrier, tracking number, and optional tracking link. Each buyer sees only their own details.'],
  ['What if delivery is disputed?', 'The remaining locked funds can go to the campaign referee, who decides how that remainder is split.'],
  ['Can social login move money?', 'No. Google, X, YouTube, and Discord are identity links only. Varial signs every money action.'],
  ['What happens to my address after delivery?', 'Private fulfilment data is deleted after receipt and the dispute window. Only anonymous campaign totals remain.'],
] as const;

export default function Home() {
  const wallet = useWallet();
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('.home-parity .home-section:not(.why-section), .home-parity .journey-card, .home-parity .rule-card, .home-parity .qna-item'));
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
  useEffect(() => {
    if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cards = Array.from(document.querySelectorAll<HTMLElement>('.home-parity .voice-card'));
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        entry.target.classList.toggle('is-flipping', entry.isIntersecting);
      });
    }, { threshold: 0.35 });
    cards.forEach((card) => io.observe(card));
    return () => io.disconnect();
  }, []);
  return (<div className="home-parity">
    <section className="hero-band">
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <p className="pill-eyebrow"><i />Group preorders, Stellar</p>
          <h1 className="hero-wave" aria-label="Preorder together. Or get 100% back."><span aria-hidden="true"><Wave text="Preorder" />{' '}<em><Wave text="together." offset={9} /></em><br /><Wave text="Or get" offset={18} /><br /><span className="hero-highlight"><Wave text="100% back." offset={24} /></span></span></h1>
          <p className="hero-lede">Your group's money locks on Stellar until the minimum is hit. Miss it, and everyone is refunded in full, automatically.</p>
          <div className="btn-row hero-ctas">
            {wallet
              ? <button className="btn btn-wallet btn-connect-home" onClick={() => go('/campaign')}>Open dashboard</button>
              : <WalletButton className="btn-connect-home" />}
          </div>
          <div className="sticker-stats" aria-label="Vavia terms at a glance">
            <div className="sticker-stat s-refund"><strong>100%</strong><span>back if the minimum fails</span></div>
            <div className="sticker-stat s-split"><strong>60 / 40</strong><span>production first, delivery last</span></div>
            <div className="sticker-stat s-fee"><strong>2%</strong><span>seller-paid success fee</span></div>
          </div>
        </div>
        <div className="hero-visual"><HoodieCard compact peek example /></div>
      </div>
    </section>

    <div className="ticker" aria-hidden="true"><div className="ticker-track">
      {[0, 1].map((copy) => <span key={copy}>Creators ✦ communities ✦ indie brands ✦ bands ✦ classes ✦ cooperatives ✦ your link, your buyers ✦&nbsp;</span>)}
    </div></div>

    <section className="home-section journey-section">
      <div className="wrap">
        <div className="section-head">
          <div><p className="pill-eyebrow">01, How it flows</p><h2>Lock. Make. Delivered.</h2></div>
          <p>From the first shared link to the parcel at the door.</p>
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
        <WhyStack />
      </div>
    </section>

    <section className="home-section qna-section">
      <div className="wrap">
        <div className="section-head qna-head">
          <div>
            <p className="pill-eyebrow">04, Q&amp;A</p>
            <h2>Quick answers, no fine print.</h2>
            <button className="btn btn-white" onClick={() => go('/how')}>How it works &amp; fees</button>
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
        <p className="voices-note">Illustrative examples, not real reviews yet.</p>
      </div>
      <div className="voices-marquee">
        <div className="voices-track">
          {[0, 1].map((copy) => (
            <div className="voices-set" key={copy} aria-hidden={copy === 1}>
              {testimonials.map(([name, role, rating, quote, bg, hair]) => (
                <article className="voice-card" key={`${copy}-${name}`}>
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
