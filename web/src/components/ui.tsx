import { useEffect, useState, type ReactNode } from 'react';
import { hoodie, mascot, mascotCelebrate, mascotGuard, mascotHoodie, mascotParcel, mascotPeek, wordmark } from '../assets/images';
import { backendLogin, fmt, useStore, type Campaign } from '../lib/state';
import { apiConfigured, apiPost } from '../lib/api';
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
  const { say, setBackendToken, refresh } = useStore();
  return (
    <button className="btn btn-wallet" disabled={busy} onClick={async () => {
      if (wallet) { say(`Connected on testnet: ${wallet.address}`); return; }
      setBusy(true);
      try {
        const stellar = await import('../lib/stellar');
        const w = await stellar.connectWallet();
        if (!w) throw new Error('Wallet connection failed.');
        setWalletGlobal(w);
        if (apiConfigured) {
          const token = await backendLogin(w.address, async (message) => (await stellar.signWalletMessage(message, w.address)).base64);
          setBackendToken(token); // memory only
          say('Freighter and backend database connected. Session stays in memory only.');
        } else {
          setBackendToken('');
          say('Freighter connected. Backend database is not hosted yet, so private data cannot be saved here.');
        }
        await refresh();
        go('/seller');
      } catch (e) { setWalletGlobal(null); setBackendToken(''); say(e instanceof Error ? e.message : 'Wallet connection failed.'); }
      finally { setBusy(false); }
    }}>
      {busy ? 'Connecting…' : wallet ? shortAddress(wallet.address) : 'Connect Freighter'}
    </button>
  );
}

export const socialProviders = [
  ['google', 'Google', 'G'], ['x', 'X / Twitter', 'X'], ['discord', 'Discord', 'D'],
] as const;
export function AuthPanel({ compact = false }: { compact?: boolean }) {
  const wallet = useWallet();
  const { say, backendToken } = useStore();
  const [busy, setBusy] = useState('');
  return (
    <div className={compact ? 'auth-panel compact' : 'auth-panel'}>
      <WalletButton />
      <p className="auth-rule"><strong>Freighter is your Vavia account.</strong> Wallet signing is required for every fund action.</p>
      <div className="auth-divider"><span>Link identity for reputation, notifications, and CS</span></div>
      <div className="auth-providers">
        {socialProviders.map(([id, label, mark]) => (
          <button key={id} className="btn auth-provider" disabled={busy === id} onClick={async () => {
            if (!apiConfigured) { say(`${label} sign-in needs the hosted backend and OAuth credentials. It is not live on this static page yet.`); return; }
            if (!wallet || !backendToken) { say(`Connect Freighter first, then link ${label}. Social identity never controls funds.`); return; }
            setBusy(id);
            try {
              const r = await apiPost(`/auth/oauth/${id}/link-start`, backendToken, { return_to: window.location.href.split('#')[0] + '#/support' });
              window.location.assign(r.authorize_url);
            } catch (e) { say(e instanceof Error ? e.message : `${label} OAuth is not configured yet.`); }
            finally { setBusy(''); }
          }}><span aria-hidden="true">{mark}</span>{busy === id ? 'Opening…' : `Continue with ${label}`}</button>
        ))}
      </div>
      <p className="muted small">Google, X, and Discord are identity only. They cannot join, refund, release, or move money. Production OAuth opens only after hosted backend credentials are configured.</p>
    </div>
  );
}

export const currentWallet = () => walletCache;
export function DisconnectButton() {
  const { say, setBackendToken } = useStore();
  return <button className="btn btn-disconnect" onClick={() => { setWalletGlobal(null); setBackendToken(''); say('Disconnected. Back to the public homepage.'); go('/'); }}>Disconnect</button>;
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
        <p className="muted">Sign up or log in with Freighter for your wallet account. Then link Google, X, or Discord for identity, reputation, notifications, and CS.</p>
        <AuthPanel />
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
          {[['/', 'Home'], ['/campaign', 'Campaign'], ['/how', 'How it works'], ['/buyer', 'Buyers'], ['/seller', 'Sellers'], ['/agent', 'Agent'], ['/overlay', 'Overlay']].map(([r, label]) => (
            <a key={r} href={`#${r}`} className={route === r ? 'active' : ''}>{label}</a>
          ))}
        </nav>
        {wallet ? <><button className="btn" onClick={() => go('/seller')}>Dashboard</button><DisconnectButton /></> : <><WalletButton /><button className="btn btn-black nav-create" onClick={() => go('/create')}>Create a preorder</button></>}
      </header>
      <main>{children}</main>
      <footer className="footer">
        <div className="footer-cta">
          <div>
            <strong>Preorder together. Or get 100% back.</strong>
            <p>Open a group preorder, share your own link, and let the contract hold the money until the minimum is real.</p>
          </div>
          <div className="footer-cta-actions">
            <button className="btn btn-white" onClick={() => go('/create')}>Create a preorder</button>
            <button className="btn footer-ghost" onClick={() => go('/campaign')}>See the example</button>
          </div>
        </div>
        <div className="footer-status" aria-label="Status">
          <span><i />Stellar Testnet demo</span><span>No real funds on this page</span><span>Freighter signing</span><span>Addresses encrypted for the seller only</span><span>Not a marketplace</span>
        </div>
        <div className="footer-grid">
          <div>
            <img src={wordmark} alt="Vavia" className="footer-mark" />
            <p>Group preorder escrow on Stellar. Miss the minimum for a full refund; hit it and funds release in stages until delivery.</p>
            <p className="footer-mini">100% refund on a missed minimum · 60 / 40 staged release · 2.5% success fee, seller pays</p>
          </div>
          <nav aria-label="Product"><strong>Product</strong><a href="#/campaign">Example campaign</a><a href="#/how">Money flow</a><a href="#/create">Create a preorder</a><a href="#/overlay">Stream overlay</a></nav>
          <nav aria-label="Roles"><strong>Roles</strong><a href="#/buyer">My order</a><a href="#/seller">Seller dashboard</a><a href="#/agent">Agent / MCP</a><a href="#/owner">Owner dashboard</a><a href="#/support">Support</a></nav>
          <nav aria-label="Rules"><strong>Rules</strong><span>Refund 100%</span><span>60 / 40 release</span><span>2.5% success fee</span><span>Terms locked at launch</span><span>Pickup code option</span></nav>
          <nav aria-label="Resources"><strong>Resources</strong><a href="#/how">How it works &amp; fees</a><a href="#/support">Help and CS</a><a href="#/">Homepage</a><span>Privacy: seller-only addresses</span><span>Data deleted after delivery</span></nav>
        </div>
        <p className="footer-disclaimer"><strong>Campaigns on Vavia are created and run by independent creators, not by Vavia.</strong> Vavia does not verify, endorse, or guarantee any creator, product, or delivery, and is not responsible for campaigns created on the platform. Only join a preorder from a creator you know and trust outside Vavia, or who has a clear, good public track record on social media and in their community. Production funds already released cannot be pulled back by the contract.</p>
        <div className="footer-bar"><span>Vavia · group preorder escrow on Stellar</span><span>Demo testnet · no real funds move on this page</span><span><a href="#/">Home</a> · <a href="#/how">How it works</a> · <a href="#/support">Support</a></span></div>
      </footer>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

export function BackendRequired({ title = 'Backend database required' }: { title?: string }) {
  const { backendStatus } = useStore();
  return (
    <section className="panel backend-required">
      <p className="eyebrow">No local demo data</p>
      <h3>{title}</h3>
      <p className="muted">
        {backendStatus === 'unconfigured'
          ? 'The backend database is not hosted for this static page yet. Nothing is saved in localStorage, sessionStorage, IndexedDB, or a browser demo.'
          : backendStatus === 'unreachable'
            ? 'The backend database is configured but unreachable right now. Private data was not saved in your browser.'
            : backendStatus === 'loading'
              ? 'Loading campaign data from the backend database.'
              : 'The backend database has no campaign record yet. Create the on-chain campaign, then register its metadata with the backend.'}
      </p>
    </section>
  );
}

export function Progress({ campaign, deadlineLabel }: { campaign?: Campaign; deadlineLabel?: string }) {
  const { c } = useStore();
  const data = campaign || c;
  if (!data) return null;
  const pctOfMinimum = data.softUnits ? Math.min(100, Math.round((data.units / data.softUnits) * 100)) : 0;
  const fill = data.hardUnits ? Math.min(100, (data.units / data.hardUnits) * 100) : 0;
  const marker = data.hardUnits ? Math.min(100, (data.softUnits / data.hardUnits) * 100) : 0;
  return (
    <div className="progress-wrap">
      <div className="progress-meta">
        <strong>{data.units}/{data.softUnits} units</strong><span>{pctOfMinimum}% of minimum</span>
      </div>
      <div className="rail volume-rail" role="progressbar" aria-valuenow={data.units} aria-valuemin={0} aria-valuemax={data.hardUnits}>
        <div className="rail-fill" style={{ width: `${fill}%` }} />
        <span className="rail-marker" style={{ left: `${marker}%` }} aria-hidden="true" />
      </div>
      <div className="progress-sub">
        <span>{data.buyers} buyers</span><span>{fmt(data.raised)} XLM locked</span><span>cap {data.hardUnits}</span><span>{deadlineLabel || `${data.deadlineDays} days left`}</span>
      </div>
    </div>
  );
}

const exampleCampaign: Campaign = {
  id: 0,
  title: 'Orbit Hoodie, Batch 01',
  seller: 'example',
  supplier: 'example',
  arbiter: 'example',
  description: 'A community hoodie, produced only if the group target is reached.',
  variants: [{ name: 'Midnight Navy', price: 42, quota: 180, claimed: 96 }],
  softUnits: 120,
  softFunds: 5040,
  hardUnits: 180,
  hardFunds: 7560,
  raised: 4032,
  units: 96,
  buyers: 81,
  phase: 'open',
  feePaid: 0,
  productionPaid: 0,
  finalPaid: 0,
  refunded: 0,
  shipsBy: 'Example',
  deadlineDays: 2,
  reviewDays: 7,
};

export function HoodieCard({ compact = false, peek = false, example = false }: { compact?: boolean; peek?: boolean; example?: boolean }) {
  const { c: liveCampaign, backendStatus } = useStore();
  const c = example ? exampleCampaign : liveCampaign;
  const [tilt, setTilt] = useState('');
  const [colour, setColour] = useState(0);
  const colours = [['Midnight Navy', '#1d2b45'], ['Bone', '#e8dcc4'], ['Moss', '#5c6e4e']] as const;
  return (
    <article className={`hoodie-card ${compact ? 'compact' : ''} ${example ? 'example-card' : ''}`}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const x = ((e.clientX - r.left) / r.width - 0.5) * 8;
        const y = ((e.clientY - r.top) / r.height - 0.5) * -8;
        setTilt(`perspective(900px) rotateX(${y}deg) rotateY(${x}deg)`);
      }}
      onMouseLeave={() => setTilt('')}>
      <div className="hoodie-visual" style={{ transform: tilt }}>
        <img src={hoodie} alt="Midnight navy community hoodie with a small orange orbit mark" />
        <span className="chip chip-live">{example ? 'Example · demo' : c ? 'Live campaign' : 'Backend not hosted'}</span>
        {c && (
          <div className="hoodie-overlay">
            <div className="hoodie-overlay-top"><strong>{c.title}</strong><span>{c.variants[0]?.price ?? 0} XLM</span></div>
            <Progress campaign={c} deadlineLabel={example ? '2 days 14h left' : undefined} />
            <div className="colour-row"><span>{colours[colour][0]}</span>
              <span className="colour-dots">{colours.map(([name, hex], i) => (
                <button key={name} aria-label={name} aria-pressed={colour === i} className={colour === i ? 'selected' : ''} style={{ background: hex }} onClick={() => setColour(i)} />
              ))}</span>
            </div>
          </div>
        )}
      </div>
      {peek && <img src={mascotPeek} alt="" aria-hidden="true" className="peek-mascot" />}
      {!example && <div className="hoodie-body">
        {c ? (<>
          <p className="eyebrow">{example ? 'Example only · not a live campaign' : `Creator wallet ${shortAddress(c.seller)}`}</p>
          <h3>{c.title}</h3>
          <p className="muted">{c.description || 'Produced only if the group target is reached.'}</p>
          <div className="card-facts">
            <span>{c.units} already preordered</span><span>{c.buyers} buyers</span><span>{fmt(c.raised)} XLM locked</span>
          </div>
        </>) : (<>
          <p className="eyebrow">Campaign data source</p>
          <h3>{backendStatus === 'ready' ? 'No campaign in the database yet' : 'Backend database not hosted yet'}</h3>
          <p className="muted">Volume, buyers, and locked funds appear here only when the backend database returns them. This page does not invent or store campaign data in your browser.</p>
        </>)}
      </div>}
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
