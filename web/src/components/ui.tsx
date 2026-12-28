import { useEffect, useState, type ReactNode } from 'react';
import { hoodie, mascot, mascotCelebrate, mascotGuard, mascotHoodie, mascotParcel, mascotPeek, wordmark } from '../assets/images';
import { fmt, useStore } from '../lib/state';
import { shortAddress, explorerTx } from '../lib/config';
import type { LiveAction, WalletState } from '../lib/stellar';

export const routes = [
  ['/', 'Home'], ['/campaign', 'Campaign'], ['/create', 'Create'], ['/seller', 'Seller'],
  ['/buyer', 'Buyer'], ['/how', 'How it works'], ['/agent', 'Agent'], ['/owner', 'Owner'], ['/overlay', 'Overlay'], ['/support', 'Support'],
] as const;

export function useRoute() {
  const [route, setRoute] = useState(() => window.location.hash.replace('#', '') || '/');
  useEffect(() => {
    const on = () => { setRoute(window.location.hash.replace('#', '') || '/'); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
export const go = (r: string) => { window.location.hash = r; };

let walletCache: WalletState = null;
const walletListeners = new Set<(w: WalletState) => void>();
export function useWallet(): WalletState {
  const [wallet, setWallet] = useState<WalletState>(walletCache);
  useEffect(() => {
    const fn = (w: WalletState) => setWallet(w);
    walletListeners.add(fn);
    return () => { walletListeners.delete(fn); };
  }, []);
  return wallet;
}
function setWalletGlobal(w: WalletState) {
  walletCache = w;
  walletListeners.forEach((fn) => fn(w));
}
export function WalletButton() {
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const { say } = useStore();
  return (
    <button className="btn btn-wallet" disabled={busy} onClick={async () => {
      if (wallet) { say(`Connected on testnet: ${wallet.address}`); return; }
      setBusy(true);
      try { const { connectWallet } = await import('../lib/stellar'); const w = await connectWallet(); setWalletGlobal(w); say('Freighter connected on Stellar Testnet.'); go('/seller'); }
      catch (e) { say(e instanceof Error ? e.message : 'Wallet connection failed.'); }
      finally { setBusy(false); }
    }}>
      {busy ? 'Connecting…' : wallet ? shortAddress(wallet.address) : 'Connect Freighter'}
    </button>
  );
}
export const currentWallet = () => walletCache;
export function DisconnectButton() {
  const { say } = useStore();
  return <button className="btn btn-disconnect" onClick={() => { setWalletGlobal(null); say('Disconnected. Back to the public homepage.'); go('/'); }}>Disconnect</button>;
}

export function Guard({ title, children }: { title: string; children: ReactNode }) {
  const wallet = useWallet();
  if (wallet) return <>{children}</>;
  return (
    <section className="section guard">
      <div className="guard-card">
        <Mascot pose="hoodie" className="guard-mascot" />
        <p className="eyebrow">Connect to continue</p>
        <h1 className="page-title">{title}</h1>
        <p className="muted">The homepage is public. Dashboards and actions open only after Freighter connects on Stellar Testnet. No keys ever touch this page.</p>
        <WalletButton />
        <p className="muted small">No Freighter yet? Install the extension, switch it to Testnet, then connect. Nothing is signed by connecting.</p>
      </div>
    </section>
  );
}

export function Layout({ route, children }: { route: string; children: ReactNode }) {
  const { toast } = useStore();
  const wallet = useWallet();
  const [menuOpen, setMenuOpen] = useState(false);
  const dashboard = Boolean(wallet) && route !== '/' && route !== '/how';
  if (dashboard) {
    return (
      <div className="shell dashboard-shell">
        <aside className="sidebar" aria-label="Dashboard">
          <a className="brand" href="#/" aria-label="Vavia home"><img src={wordmark} alt="Vavia" /></a>
          <p className="side-wallet">{wallet ? shortAddress(wallet.address) : ''}<span>Stellar Testnet</span></p>
          <nav className="side-nav">
            {routes.filter(([r]) => r !== '/').map(([r, label]) => (
              <a key={r} href={`#${r}`} className={route === r ? 'active' : ''}>{label}</a>
            ))}
          </nav>
          <DisconnectButton />
        </aside>
        <div className="dashboard-main"><main>{children}</main></div>
        <button className="fab" aria-expanded={menuOpen} aria-label="Dashboard menu" onClick={() => setMenuOpen(!menuOpen)}>Menu</button>
        {menuOpen && (
          <nav className="fab-menu" aria-label="Dashboard menu">
            {routes.filter(([r]) => r !== '/').map(([r, label]) => (
              <a key={r} href={`#${r}`} className={route === r ? 'active' : ''} onClick={() => setMenuOpen(false)}>{label}</a>
            ))}
            <DisconnectButton />
          </nav>
        )}
        {toast && <div className="toast" role="status">{toast}</div>}
      </div>
    );
  }
  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/" aria-label="Vavia home"><img src={wordmark} alt="Vavia" /></a>
        <nav className="nav" aria-label="Main">
          {[['/', 'Home'], ['/campaign', 'Campaign'], ['/how', 'How it works']].map(([r, label]) => (
            <a key={r} href={`#${r}`} className={route === r ? 'active' : ''}>{label}</a>
          ))}
        </nav>
        {wallet ? <><button className="btn" onClick={() => go('/seller')}>Dashboard</button><DisconnectButton /></> : <WalletButton />}
      </header>
      <main>{children}</main>
      <footer className="footer">
        <img src={wordmark} alt="Vavia" className="footer-mark" />
        <p>Group preorder escrow on Stellar testnet. Sellers bring their own buyers. Not a marketplace, not a token presale.</p>
        <p className="muted">Demo data stays in this browser. Live actions sign only on Stellar Testnet with Freighter.</p>
      </footer>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

export function Progress() {
  const { c } = useStore();
  const pct = Math.min(100, Math.round((c.raised / c.softFunds) * 100));
  return (
    <div className="progress-wrap">
      <div className="progress-meta">
        <strong>{fmt(c.raised)} XLM</strong><span>{pct}% of soft cap</span>
      </div>
      <div className="rail" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="rail-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="progress-sub">
        <span>{c.units} / {c.softUnits} units</span><span>{c.buyers} buyers</span><span>{c.deadlineDays} days left</span>
      </div>
    </div>
  );
}

export function HoodieCard({ compact = false, peek = false }: { compact?: boolean; peek?: boolean }) {
  const { c } = useStore();
  const [tilt, setTilt] = useState('');
  return (
    <article className={`hoodie-card ${compact ? 'compact' : ''}`}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const x = ((e.clientX - r.left) / r.width - 0.5) * 8;
        const y = ((e.clientY - r.top) / r.height - 0.5) * -8;
        setTilt(`perspective(900px) rotateX(${y}deg) rotateY(${x}deg)`);
      }}
      onMouseLeave={() => setTilt('')}>
      <div className="hoodie-visual" style={{ transform: tilt }}>
        <img src={hoodie} alt="Bone cream community hoodie with a small orange V mark" />
                      </div>
      {peek && <img src={mascotPeek} alt="" aria-hidden="true" className="peek-mascot" />}
      <div className="hoodie-body">
        <p className="eyebrow">{c.seller}</p>
        <h3>{c.title}</h3>
        <p className="muted">Heavyweight fleece, sizes S to XXL. Produced only if the group target is reached.</p>
        <div className="card-facts">
          <span>From {Math.min(...c.variants.map((v) => v.price))} XLM</span>
          <span>{c.deadlineDays} days left</span>
          <span>{c.variants.reduce((a, v) => a + v.quota - v.claimed, 0)} left of {c.variants.reduce((a, v) => a + v.quota, 0)}</span>
        </div>
        <Progress />
      </div>
    </article>
  );
}

const poses = { key: mascot, hoodie: mascotHoodie, parcel: mascotParcel, guard: mascotGuard, celebrate: mascotCelebrate, peek: mascotPeek } as const;
export type MascotPose = keyof typeof poses;
export function Mascot({ className = '', pose = 'key' }: { className?: string; pose?: MascotPose }) {
  const [wiggle, setWiggle] = useState(false);
  return (
    <span className={`mascot-wrap ${className}`}>
      <img src={poses[pose]} alt="Vavia vault keeper mascot"
        className={`mascot ${wiggle ? 'wiggle' : ''}`}
        onClick={() => { setWiggle(true); window.setTimeout(() => setWiggle(false), 700); }} />
      <span className="sparkle sp1" aria-hidden="true" />
      <span className="sparkle sp2" aria-hidden="true" />
      <span className="sparkle sp3" aria-hidden="true" />
    </span>
  );
}

export function LivePanel() {
  const { say } = useStore();
  const [id, setId] = useState(2);
  const [variant, setVariant] = useState(0);
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState('');
  const [lastTx, setLastTx] = useState('');
  const [review, setReview] = useState<Record<string, unknown> | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const valid = Number.isInteger(id) && id >= 1 && Number.isInteger(variant)
    && variant >= 0 && variant <= 7 && Number.isInteger(qty) && qty >= 1 && qty <= 100;
  const reviewLive = async () => {
    const wallet = currentWallet();
    if (!wallet) { say('Connect Freighter on Stellar Testnet first.'); return; }
    if (!valid) { say('Campaign, variant, and quantity must be whole numbers in range.'); return; }
    setBusy('review'); setConfirmed(false);
    try {
      const { readCampaign } = await import('../lib/stellar');
      setReview(await readCampaign(id, wallet.address));
      say('Live campaign loaded. Check every line before signing.');
    } catch (e) { setReview(null); say(e instanceof Error ? e.message : 'Could not read the live campaign.'); }
    finally { setBusy(''); }
  };
  const run = async (action: LiveAction) => {
    const wallet = currentWallet();
    if (!wallet) { say('Connect Freighter on Stellar Testnet first.'); return; }
    if (!valid || !review || !confirmed) { say('Review the live campaign and confirm the summary first.'); return; }
    setBusy(action);
    try {
      const { invokeLive } = await import('../lib/stellar');
      const r = await invokeLive(action, wallet.address, id, variant, qty);
      setLastTx(r.hash);
      say(`${action} confirmed on testnet.`);
    } catch (e) { say(e instanceof Error ? e.message : 'Live action failed.'); }
    finally { setBusy(''); }
  };
  const variants = (review?.variants as Array<Record<string, unknown>> | undefined) ?? [];
  const price = variants[variant] ? Number(variants[variant].price) / 10_000_000 : 0;
  const line = (label: string, v: unknown) => (
    <div className="row" key={label}><span>{label}</span><strong className="mono-sm">{String(v ?? 'none')}</strong></div>
  );
  return (
    <section className="panel live-panel">
      <p className="eyebrow">Live testnet</p>
      <h3>Review first, then sign with Freighter</h3>
      <p className="muted">This panel reads the real campaign before any signature. Simulation runs before signing, the network fee is capped at 1 XLM, and the wrong network means nothing is signed.</p>
      <div className="form-grid">
        <label>Campaign ID<input type="number" min={1} step={1} value={id} onChange={(e) => { setId(Number(e.target.value)); setReview(null); setConfirmed(false); }} /></label>
        <label>Variant<input type="number" min={0} max={7} step={1} value={variant} onChange={(e) => { setVariant(Number(e.target.value)); setConfirmed(false); }} /></label>
        <label>Quantity<input type="number" min={1} max={100} step={1} value={qty} onChange={(e) => { setQty(Number(e.target.value)); setConfirmed(false); }} /></label>
      </div>
      <div className="btn-row">
        <button className="btn" disabled={!!busy || !valid} onClick={reviewLive}>{busy === 'review' ? 'Reading…' : 'Review live campaign'}</button>
      </div>
      {review && (
        <div className="review-box">
          {line('Status', review.status)}
          {line('Seller', review.seller)}
          {line('Arbiter', review.arbiter)}
          {line('Fee recipient (locked at deployment)', review.fee_recipient)}
          {line('Supplier', review.supplier)}
          {line('Variant price', price ? `${price} XLM` : 'unknown variant')}
          {line('Your total', price ? `${price * qty} XLM for ${qty}` : 'unknown')}
          {line('Soft cap', `${String(review.min_units)} units · ${Number(review.min_raised) / 10_000_000} XLM`)}
          {line('Hard cap', `${String(review.max_units)} units`)}
          {line('Deadline (unix)', review.deadline)}
          {line('Production share', `${Number(review.production_bps) / 100}% of net`)}
          {line('Terms fingerprint', review.terms_hash instanceof Uint8Array
            ? Array.from(review.terms_hash as Uint8Array).map((b) => b.toString(16).padStart(2, '0')).join('')
            : review.terms_hash)}
          <label className="confirm-line">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            I checked the seller, total, deadline, and terms above.
          </label>
        </div>
      )}
      <div className="btn-row">
        <button className="btn btn-primary" disabled={!!busy || !review || !confirmed} onClick={() => run('contribute')}>{busy === 'contribute' ? 'Signing…' : 'Contribute live'}</button>
        <button className="btn" disabled={!!busy || !review || !confirmed} onClick={() => run('claim_refund')}>Claim refund</button>
        <button className="btn" disabled={!!busy || !review || !confirmed} onClick={() => run('release_production')}>Release production</button>
        <button className="btn" disabled={!!busy || !review || !confirmed} onClick={() => run('confirm_received')}>Confirm received</button>
      </div>
      {lastTx && <p><a href={explorerTx(lastTx)} target="_blank" rel="noreferrer">View transaction on explorer</a></p>}
    </section>
  );
}

export function Stat({ label, value }: { label: string; value: string }) {
  return <div className="stat"><span>{label}</span><strong>{value}</strong></div>;
}
