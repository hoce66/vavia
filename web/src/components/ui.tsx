import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { bookCover, hoodie, hoodieFolded, hoodieFront, vinylCover, wordmark, xlmCoin } from '../assets/images';
import { mascotWaving, mascotPointing, mascotParcel, mascotGuard, mascotCelebrate, mascotPeek, mascotCourier } from '../assets/mascots';
import { AVATAR_COLORS, backendLogin, backendLogout, fmt, getRememberMe, setRememberMe, useStore, type Campaign } from '../lib/state';
import { apiConfigured, apiGet, apiPost } from '../lib/api';
import { canSeeRoute, hasGlobalRole } from '../lib/roles';
import { shortAddress, explorerTx } from '../lib/config';
import type { LiveAction, WalletState } from '../lib/stellar';

export function XlmCoin({ size = 18 }: { size?: number }) {
  return <img className="xlm-coin" src={xlmCoin} alt="" aria-hidden="true" width={size} height={size} />;
}

export const routes = [
  ['/', 'Home'], ['/campaign', 'Campaigns'], ['/create', 'Create'], ['/seller', 'Selling'],
  ['/buyer', 'My orders'], ['/how', 'How it works'], ['/agent', 'Assistant'], ['/owner', 'Owner'], ['/overlay', 'Live stream'], ['/support', 'Support'], ['/settings', 'Settings'],
] as const;


const navIcons: Record<string, string> = {
  '/campaign': 'M4 20V10m6 10V4m6 16v-7m4 7H2',
  '/create': 'M12 5v14M5 12h14',
  '/seller': 'M4 7h16M4 12h16M4 17h10',
  '/buyer': 'M6 8h12l-1 12H7L6 8Zm3 0a3 3 0 0 1 6 0',
  '/how': 'M12 11v6m0-10h.01M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z',
  '/agent': 'M8 8h8v8H8zM12 8V4m-6 8H2m20 0h-4m-6 4v4',
  '/owner': 'M4 19V5m0 14h16M8 15v-4m4 4V8m4 7v-6',
  '/overlay': 'M4 5h16v11H4zM9 20h6',
  '/support': 'M5 12a7 7 0 0 1 14 0v5a3 3 0 0 1-3 3h-2m-9-8v5H4v-5h1Zm14 0v5h1v-5h-1Z',
  '/settings': 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4 3a7.8 7.8 0 0 0 1.1-3H17a5.2 5.2 0 0 1-.8-2l2.4-1.4-2-3.4-2.4 1.4a5.2 5.2 0 0 1-1.7-1L12.9 5h-1.8l.4 3.6a5.2 5.2 0 0 1-1.7 1L7.4 8.2l-2 3.4L7.8 13a5.2 5.2 0 0 1-.8 2H3.5a7.8 7.8 0 0 0 1.1 3l3-1.7a5.2 5.2 0 0 1 1.7 1l-.4 3.6h1.8l-.4-3.6a5.2 5.2 0 0 1 1.7-1l3 1.7Z',
};
export function NavIcon({ route }: { route: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={navIcons[route] || navIcons['/campaign']} />
    </svg>
  );
}

export const MASCOT_PPS: [string, string, string][] = [
  ['mascot:waving', 'Waving', mascotWaving], ['mascot:celebrate', 'Celebrate', mascotCelebrate],
  ['mascot:parcel', 'Parcel', mascotParcel], ['mascot:courier', 'Courier', mascotCourier],
  ['mascot:peek', 'Peeking', mascotPeek], ['mascot:pointing', 'Pointing', mascotPointing],
  ['mascot:guard', 'Guard', mascotGuard],
];
export const avatarSrc = (image?: string) =>
  image?.startsWith('data:image/') ? image : MASCOT_PPS.find(([id]) => id === image)?.[2] || '';
export function Avatar({ name, color, image, className = '' }: { name: string; color?: string; image?: string; className?: string }) {
  const initial = (name.replace(/^@/, '').trim().charAt(0) || 'V').toUpperCase();
  const src = avatarSrc(image);
  return (
    <span className={`avatar-dot ${className}`} style={{ background: color || AVATAR_COLORS[0] }} aria-hidden="true">
      {src ? <img src={src} alt="" /> : initial}
    </span>
  );
}
export const creatorName = (c: Campaign) => c.sellerName || c.sellerIdentities[0]?.displayName
  || (c.sellerIdentities[0] ? `@${c.sellerIdentities[0].handle.replace(/^@/, '')}` : `Creator ${shortAddress(c.seller)}`);

export function productFallback(title: string) {
  if (/hoodie|shirt|tee|jacket|clothing/i.test(title)) return hoodie;
  if (/vinyl|album|record|cd|music|band/i.test(title)) return vinylCover;
  if (/book|novel|atlas|print|paperback|hardcover/i.test(title)) return bookCover;
  return bookCover;
}

export function useRoute() {
  const [route, setRoute] = useState(() => (window.location.hash.replace('#', '') || '/').split('?')[0]);
  useEffect(() => {
    const on = () => { setRoute((window.location.hash.replace('#', '') || '/').split('?')[0]); window.scrollTo(0, 0); };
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
async function serverLogout(token: string) {
  try { await backendLogout(token); return true; } catch { return false; }
}
export function WalletButton({ stay = false, className = '' }: { stay?: boolean; className?: string } = {}) {
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const { say, setBackendToken, refresh } = useStore();
  return (
    <button type="button" className={`btn btn-wallet ${className}`} disabled={busy} aria-label={wallet ? `Wallet connected: ${wallet.address}` : 'Connect wallet'} title={wallet ? wallet.address : 'Connect wallet'} onClick={async () => {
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
          say('Wallet connected. You are in.');
        } else {
          setBackendToken('');
          say('Wallet connected.');
        }
        await refresh();
        if (!stay) go('/campaign');
      } catch (e) { setWalletGlobal(null); setBackendToken(''); say(e instanceof Error ? e.message : 'Wallet connection failed.'); }
      finally { setBusy(false); }
    }}>
      {busy ? 'Opening Varial...' : wallet ? `Connected, ${shortAddress(wallet.address)}` : 'Connect wallet'}
    </button>
  );
}

export const socialProviders = [
  ['google', 'Google'], ['x', 'X'], ['youtube', 'YouTube'], ['discord', 'Discord'],
] as const;

function SocialIcon({ id }: { id: string }) {
  if (id === 'google') return (
    <svg className="social-icon" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>
  );
  if (id === 'x') return (
    <svg className="social-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#000" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.451-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z"/></svg>
  );
  if (id === 'youtube') return (
    <svg className="social-icon social-icon-wide" viewBox="0 0 28 20" aria-hidden="true"><path fill="#FF0000" d="M27.4 3.1a3.5 3.5 0 0 0-2.5-2.5C22.7 0 14 0 14 0S5.3 0 3.1.6A3.5 3.5 0 0 0 .6 3.1 36.6 36.6 0 0 0 0 10a36.6 36.6 0 0 0 .6 6.9 3.5 3.5 0 0 0 2.5 2.5C5.3 20 14 20 14 20s8.7 0 11.9-.6a3.5 3.5 0 0 0 2.5-2.5A36.6 36.6 0 0 0 28 10a36.6 36.6 0 0 0-.6-6.9Z"/><path fill="#fff" d="M11.2 14.3V5.7L18.5 10l-7.3 4.3Z"/></svg>
  );
  return (
    <svg className="social-icon social-icon-wide" viewBox="0 0 256 199" aria-hidden="true"><path fill="#5865F2" d="M216.856 16.597A208.502 208.502 0 0 0 164.042 0c-2.275 4.113-4.933 9.645-6.766 14.046-19.692-2.961-39.203-2.961-58.533 0C96.911 9.645 94.193 4.113 91.897 0a207.809 207.809 0 0 0-52.855 16.638C5.618 67.147-3.443 116.4 1.087 164.956c22.169 16.555 43.653 26.612 64.775 33.193A161.094 161.094 0 0 0 79.735 175.3a136.413 136.413 0 0 1-21.846-10.632 108.636 108.636 0 0 0 5.356-4.237c42.122 19.702 87.89 19.702 129.51 0a131.66 131.66 0 0 0 5.355 4.237 136.07 136.07 0 0 1-21.886 10.653c4.006 8.02 8.638 15.67 13.873 22.848 21.142-6.58 42.646-16.637 64.815-33.213 5.316-56.288-9.08-105.09-38.056-148.36ZM85.474 135.095c-12.645 0-23.015-11.805-23.015-26.18s10.149-26.2 23.015-26.2c12.867 0 23.236 11.804 23.015 26.2.02 14.375-10.148 26.18-23.015 26.18Zm85.051 0c-12.645 0-23.014-11.805-23.014-26.18s10.148-26.2 23.014-26.2c12.867 0 23.236 11.804 23.015 26.2.02 14.375-10.148 26.18-23.015 26.18Z"/></svg>
  );
}
export function RememberMe() {
  const [remember, setRemember] = useState(getRememberMe());
  return (
    <label className="remember-me">
      <input type="checkbox" checked={remember} onChange={(e) => { setRemember(e.target.checked); setRememberMe(e.target.checked); }} />
      <span>Remember me for 5 hours</span>
    </label>
  );
}
export function AuthPanel({ compact = false }: { compact?: boolean }) {
  const wallet = useWallet();
  const { say, backendToken } = useStore();
  const [busy, setBusy] = useState('');
  const [configured, setConfigured] = useState<Record<string, boolean> | null>(apiConfigured ? null : {});
  useEffect(() => {
    if (!apiConfigured) return;
    let live = true;
    apiGet('/auth/providers').then((r) => {
      if (!live) return;
      const social = r.social || {};
      setConfigured(Object.fromEntries(Object.entries(social).map(([k, v]: [string, any]) => [k, Boolean(v?.configured)])));
    }).catch(() => { if (live) setConfigured({}); });
    return () => { live = false; };
  }, []);
  return (
    <div className={compact ? 'auth-panel compact' : 'auth-panel'}>
      <WalletButton stay />
      {!wallet && <RememberMe />}
      <div className="auth-divider"><span>or link identity</span></div>
      <div className="auth-providers">
        {socialProviders.map(([id, label]) => {
          const live = configured?.[id] === true;
          const checking = configured === null;
          return (
          <button key={id} className="btn auth-provider" disabled={busy === id || checking || !live}
            title={live ? `Link ${label}` : `${label} identity linking is not live yet`} onClick={async () => {
            if (!apiConfigured) { say(`${label} sign-in needs the hosted backend and OAuth credentials. It is not live on this static page yet.`); return; }
            if (!wallet || !backendToken) { say(`Connect Varial first, then link ${label}. Social identity never controls funds.`); return; }
            setBusy(id);
            try {
              const r = await apiPost(`/auth/oauth/${id}/link-start`, backendToken, { return_to: window.location.href.split('#')[0] + '#/support' });
              window.location.assign(r.authorize_url);
            } catch (e) { say(e instanceof Error ? e.message : `${label} OAuth is not configured yet.`); }
            finally { setBusy(''); }
          }}><SocialIcon id={id} /><span>{busy === id ? 'Opening...' : checking ? `${label}...` : live ? label : `${label}, not live yet`}</span></button>
          );
        })}
      </div>
      <p className="muted small auth-note">Identity only, never funds. Buttons marked not live yet cannot be used until that provider is switched on.</p>
    </div>
  );
}

export const currentWallet = () => walletCache;
export function DisconnectButton({ compact = false }: { compact?: boolean }) {
  const { say, setBackendToken, backendToken } = useStore();
  const logout = async () => {
    const gone = await serverLogout(backendToken);
    setWalletGlobal(null); setBackendToken('');
    say(gone ? 'Logged out. Back to the public homepage.' : 'Logged out here. The server session may live until it expires.');
    go('/');
  };
  if (compact) return (
    <button type="button" className="header-icon-btn header-logout" aria-label="Log out" title="Log out" onClick={logout}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3M16 17l5-5-5-5M21 12H9" /></svg>
    </button>
  );
  return <button className="btn btn-disconnect" onClick={logout}>Log out</button>;
}

export function Guard({ title, hint, requireOwner = false, children }: { title: string; hint?: string; requireOwner?: boolean; children: ReactNode }) {
  const wallet = useWallet();
  const { roles, rolesLoaded, sessionRestoring, restoredAddress } = useStore();
  const restoring = sessionRestoring || Boolean(restoredAddress);
  useEffect(() => {
    if (!wallet && !restoring) window.location.hash = '/';
  }, [wallet, restoring]);
  if (!wallet) {
    return restoring
      ? <section className="section guard"><p className="muted">Checking your session...</p></section>
      : null;
  }
  if (requireOwner && !hasGlobalRole(roles, 'owner')) {
    return (
      <section className="section guard">
        <div className="guard-card">
          <div className="guard-head">
            <span className="guard-tile"><Mascot pose="guard" className="guard-mascot" /></span>
            <div>
              <p className="eyebrow">{rolesLoaded ? 'Owner only' : 'Checking access'}</p>
              <h1 className="page-title guard-title">{rolesLoaded ? 'This page is for the Vavia owner.' : 'One moment...'}</h1>
              <p className="guard-hint">{rolesLoaded ? 'Your wallet can still create preorders, back campaigns, and use support.' : 'We are checking what this wallet can open.'}</p>
            </div>
          </div>
          {rolesLoaded && <button className="btn btn-primary" onClick={() => go('/seller')}>Go to my campaigns</button>}
        </div>
      </section>
    );
  }
  return <>{children}</>;
}


export function DashFooter() {
  return (
    <footer className="dash-footer">
      <div className="dash-footer-brand">
        <img src={wordmark} alt="Vavia" />
        <p>Group preorders on Stellar. Preorder together, or get 100% back.</p>
      </div>
      <nav aria-label="Dashboard footer">
        <a href="#/campaign">Campaigns</a><a href="#/create">Create</a><a href="#/buyer">My orders</a>
        <a href="#/seller">Selling</a><a href="#/how">How it works</a><a href="#/docs">Docs</a><a href="#/qna">Q&amp;A</a><a href="#/terms">Terms</a><a href="#/support">Support</a>
      </nav>
      <p className="dash-footer-note">Testnet demo, no real funds. Campaigns belong to independent creators. Production funds already released cannot be pulled back.</p>
    </footer>
  );
}

function Toast() {
  const { toast } = useStore();
  if (!toast) return null;
  const mark = toast.kind === 'error' ? '!' : toast.kind === 'success' ? '✓' : 'i';
  const title = toast.kind === 'error' ? 'Something stopped' : toast.kind === 'success' ? 'Done' : 'Heads up';
  return (
    <div className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      <span className="toast-mark" aria-hidden="true">{mark}</span>
      <span className="toast-body"><strong>{title}</strong><span>{toast.text}</span></span>
    </div>
  );
}

export function Layout({ route, children }: { route: string; children: ReactNode }) {
  const { roles, say, setBackendToken, profile, restoredAddress, backendToken } = useStore();
  useEffect(() => {
    if (restoredAddress && !walletCache) setWalletGlobal({ address: restoredAddress, network: 'TESTNET' });
  }, [restoredAddress]);
  const wallet = useWallet();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const shownName = profile.displayName || (wallet ? shortAddress(wallet.address) : '');
  const headerRightRef = useRef<HTMLDivElement>(null);
  const dashboard = Boolean(wallet) && route !== '/';
  useEffect(() => { setProfileOpen(false); setMenuOpen(false); }, [route]);
  useEffect(() => {
    if (!profileOpen) return;
    const onDown = (e: MouseEvent) => {
      if (headerRightRef.current && !headerRightRef.current.contains(e.target as Node)) setProfileOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setProfileOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [profileOpen]);
  const logout = async () => {
    setProfileOpen(false);
    const gone = await serverLogout(backendToken);
    setWalletGlobal(null); setBackendToken('');
    say(gone ? 'Logged out. Back to the public homepage.' : 'Logged out here. The server session may live until it expires.');
    go('/');
  };
  if (dashboard) {
    return (
      <div className="shell dashboard-shell" data-route={route} data-theme={theme}>
        <aside className="sidebar" aria-label="Dashboard">
          <a className="brand" href="#/" aria-label="Vavia home"><img src={wordmark} alt="Vavia" /></a>
          <nav className="side-nav">
            <p className="side-group">Discover</p>
            {routes.filter(([r]) => ['/campaign', '/how'].includes(r)).map(([r, label]) => (
              <a key={r} href={`#${r}`} className={route === r ? 'active' : ''} aria-current={route === r ? 'page' : undefined}><NavIcon route={r} /><span>{label}</span></a>
            ))}
            <p className="side-group">My workspace</p>
            {routes.filter(([r]) => ['/buyer', '/seller', '/create'].includes(r)).map(([r, label]) => (
              <a key={r} href={`#${r}`} className={route === r ? 'active' : ''} aria-current={route === r ? 'page' : undefined}><NavIcon route={r} /><span>{label}</span></a>
            ))}
            <p className="side-group">Help</p>
            {routes.filter(([r]) => ['/agent', '/overlay', '/support', '/settings', '/owner'].includes(r) && canSeeRoute(r, roles)).map(([r, label]) => (
              <a key={r} href={`#${r}`} className={route === r ? 'active' : ''} aria-current={route === r ? 'page' : undefined}><NavIcon route={r} /><span>{label}</span></a>
            ))}
          </nav>
          <DisconnectButton />
        </aside>
        <div className="dashboard-main">
          <header className="dash-header">
            <div className="dash-crumb"><NavIcon route={route} /><strong>{routes.find(([r]) => r === route)?.[1] || (route === '/creator' ? 'Creator' : 'Dashboard')}</strong></div>
            <div className="dash-header-right" ref={headerRightRef}>
              <span className="net-pill"><span className="wallet-dot" aria-hidden="true" />Testnet</span>
              <button type="button" className="profile-btn glass-btn" aria-label="Profile menu" aria-haspopup="menu"
                aria-expanded={profileOpen} onClick={() => setProfileOpen(!profileOpen)}>
                <Avatar name={shownName} color={profile.avatarColor} image={profile.avatarImage} className="profile-avatar" />
                <span className="profile-btn-wallet">{shownName}</span>
                <svg className="profile-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {profileOpen && (
                <div className="header-panel glass-panel profile-menu" role="menu" aria-label="Profile">
                  <p className="glass-label">Appearance</p>
                  <div className="theme-switch" role="group" aria-label="Theme">
                    <button type="button" aria-pressed={theme === 'light'} className={theme === 'light' ? 'active' : ''} onClick={() => setTheme('light')}>Light</button>
                    <button type="button" aria-pressed={theme === 'dark'} className={theme === 'dark' ? 'active' : ''} onClick={() => setTheme('dark')}>Dark</button>
                  </div>
                  <div className="glass-divider" />
                  <button type="button" role="menuitem" className="header-panel-link" onClick={() => { setProfileOpen(false); go('/settings'); }}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.5h0a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.4 1Z" /></svg>
                    Settings
                  </button>
                  <button type="button" role="menuitem" className="header-panel-link glass-logout" onClick={logout}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3M16 17l5-5-5-5M21 12H9" /></svg>
                    Log out
                  </button>
                </div>
              )}
            </div>
          </header>
          <main>{children}</main><DashFooter /></div>
        <nav className="dock" aria-label="Dashboard">
          {routes.filter(([r]) => ['/campaign', '/create', '/seller', '/buyer', '/support'].includes(r)).map(([r, label]) => (
            <a key={r} href={`#${r}`} className={route === r ? 'active' : ''} aria-current={route === r ? 'page' : undefined}><NavIcon route={r} /><span>{label}</span></a>
          ))}
        </nav>
        <button className="fab" aria-expanded={menuOpen} aria-label="Dashboard menu" onClick={() => setMenuOpen(!menuOpen)}>Menu</button>
        {menuOpen && (
          <nav className="fab-menu" aria-label="Dashboard menu">
            {routes.filter(([r]) => r !== '/' && canSeeRoute(r, roles)).map(([r, label]) => (
              <a key={r} href={`#${r}`} className={route === r ? 'active' : ''} onClick={() => setMenuOpen(false)}><NavIcon route={r} /><span>{label}</span></a>
            ))}
            <DisconnectButton />
          </nav>
        )}
        <Toast />
      </div>
    );
  }
  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/" aria-label="Vavia home"><img src={wordmark} alt="Vavia" /></a>
        {wallet
          ? <button className="btn btn-wallet btn-connect-home" onClick={() => go('/campaign')}>Open dashboard</button>
          : <WalletButton className="btn-connect-home" />}
      </header>
      <main>{children}</main>
      <footer className="footer">
        <div className="footer-cta">
          <div>
            <strong>Open a preorder your group can follow.</strong>
            <p>Set the batch, share your link, and keep every buyer on the same page.</p>
          </div>
          <div className="footer-cta-actions">
            {wallet
              ? <button className="btn btn-white" onClick={() => go('/campaign')}>Open dashboard</button>
              : <WalletButton className="btn-white" />}
          </div>
        </div>
        <div className="footer-status" aria-label="Status">
          <span><i />Stellar Testnet demo</span><span>No real funds on this page</span><span>Varial signing</span>
        </div>
        <div className="footer-grid">
          <div>
            <img src={wordmark} alt="Vavia" className="footer-mark" />
            <p className="footer-intro">Group preorders on Stellar for creators and communities.</p>
            <ul className="footer-terms" aria-label="Vavia terms">
              <li><strong>100%</strong><span>refund if missed</span></li>
              <li><strong>60 / 40</strong><span>staged release</span></li>
              <li><strong>2%</strong><span>seller-paid fee</span></li>
            </ul>
          </div>
          <nav aria-label="Product"><strong>Product</strong><a href="#/docs">Docs</a><a href="#/how">How it works and fees</a><a href="#/qna">Q&amp;A</a><a href="#/support">Support</a></nav>
          <nav aria-label="Roles"><strong>Inside the dashboard</strong><span>Campaigns and orders</span><span>Selling and delivery</span><span>Live stream card</span><span>Connect a wallet to enter</span></nav>
          <nav aria-label="Rules"><strong>Rules</strong><a href="#/terms">Terms</a><span>Terms locked at launch</span><span>Pickup code option</span><span>Private tracking</span><span>Creator responsibility</span></nav>
          <nav aria-label="Resources"><strong>Resources</strong><a href="#/">Homepage</a><a href="#/docs">Product explanation</a><a href="#/qna">Common questions</a><span>Private data deleted after delivery</span></nav>
        </div>
        <p className="footer-disclaimer"><strong>Campaigns belong to independent creators.</strong> Vavia provides the contract and tools, not a guarantee of the creator, product, or delivery. Production funds already released cannot be pulled back.</p>
        <div className="footer-bar"><span>Built on Stellar</span><span><a href="#/">Home</a>, <a href="#/docs">Docs</a>, <a href="#/qna">Q&amp;A</a>, <a href="#/terms">Terms</a>, <a href="#/support">Support</a></span></div>
      </footer>
      <Toast />
    </div>
  );
}

export function BackendRequired({ title = 'Nothing here yet' }: { title?: string }) {
  const wallet = useWallet();
  const { backendStatus } = useStore();
  const loading = backendStatus === 'loading';
  return (
    <section className="panel empty-state">
      <Mascot pose="parcel" className="empty-mascot" />
      <h3>{loading ? 'One moment...' : title}</h3>
      <p className="muted">
        {loading
          ? 'We are fetching your preorder details.'
          : backendStatus === 'unreachable'
            ? 'We could not reach Vavia just now. Your money stays locked in the contract, nothing is lost. Try again in a minute.'
            : 'When a preorder is running, it will show up here with its progress, delivery, and receipts. Start one, or browse live campaigns first.'}
      </p>
      {!loading && (
        <div className="btn-row empty-actions">
          <button className="btn btn-primary" onClick={() => go(wallet ? '/campaign' : '/')}>{wallet ? 'All campaigns' : 'Back to homepage'}</button>
        </div>
      )}
    </section>
  );
}

export function Progress({ campaign, deadlineLabel, compact = false }: { campaign?: Campaign; deadlineLabel?: string; compact?: boolean }) {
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
      {!compact && <div className="progress-sub">
        <span>{data.buyers} buyers</span><span>{fmt(data.raised)} XLM locked</span><span>maximum {data.hardUnits}</span><span>{deadlineLabel || `${data.deadlineDays} days left`}</span>
      </div>}
    </div>
  );
}

const exampleCampaign: Campaign = {
  id: 0,
  contractCampaignId: null,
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
  shippingEnabled: false, shippingFlat: 0, shippingZones: [], images: [],
  sellerName: 'Orbit Studio', sellerAvatarColor: '#f04e23', sellerAvatarImage: 'mascot:celebrate',
  sellerIdentities: [], identityVerified: false, officialLinkUrl: '', officialLinkStatus: 'not_submitted',
};

export function HoodieCard({ compact = false, peek = false, example = false, campaign }: { compact?: boolean; peek?: boolean; example?: boolean; campaign?: Campaign }) {
  const { backendStatus } = useStore();
  const c = example ? exampleCampaign : campaign || null;
  const [color, setColor] = useState(0);
  const [photo, setPhoto] = useState(0);
  const colors = [['Midnight Navy', '#1d2b45'], ['Bone', '#e8dcc4'], ['Moss', '#5c6e4e']] as const;

  const visual = (
    <div className="hoodie-visual">
{c?.images?.length
        ? <img src={c.images[Math.min(photo, c.images.length - 1)]} alt={`${c.title} product photo ${Math.min(photo, c.images.length - 1) + 1} of ${c.images.length}`} />
        : c
          ? <img src={productFallback(c.title)} alt={`${c.title} product preview`} />
          : <img src={bookCover} alt="Vavia product preview" />}
      {c && c.images.length > 1 && (
        <span className="photo-slide-controls">
          <button type="button" aria-label="Previous product photo" onClick={() => setPhoto((photo - 1 + c.images.length) % c.images.length)}>‹</button>
          <span>{Math.min(photo, c.images.length - 1) + 1} / {c.images.length}</span>
          <button type="button" aria-label="Next product photo" onClick={() => setPhoto((photo + 1) % c.images.length)}>›</button>
        </span>
      )}
      <span className="chip chip-live">{example ? 'Example' : c ? c.phase : 'No campaign yet'}</span>
      {c && (
        <div className="hoodie-overlay">
          <div className="hoodie-overlay-top"><strong>{c.title}</strong><span>{c.variants[0]?.price ?? 0} XLM</span></div>
          {example && <Progress campaign={c} deadlineLabel="2 days 14h left" />}
          {(example || (!c.images.length && /hoodie|shirt|tee|jacket|clothing/i.test(c.title))) && <div className="color-row"><span>{colors[color][0]}</span>
            <span className="color-dots">{colors.map(([name, hex], i) => (
              <button key={name} type="button" aria-label={name} aria-pressed={color === i} className={color === i ? 'selected' : ''} style={{ background: hex }} onClick={() => setColor(i)} />
            ))}</span>
          </div>}
        </div>
      )}
    </div>
  );

  // Homepage box: the labelled example as it was, full clothing
  // visual with the data overlaid and the mascot peeking in from
  // the right edge. Not a live campaign.
  if (example && c) {
    return (
      <article className="hoodie-card example-card showcase-card" aria-label="Example preorder for Orbit Hoodie, Batch 01">
        {visual}
        {peek && (
          <span className="peek-mascot peek-alive" aria-hidden="true">
            <img src={mascotPeek} alt="" className="peek-base" />
            <img src={mascotPeek} alt="" className="peek-tail" />
            <img src={mascotPeek} alt="" className="peek-ear peek-ear-left" />
            <img src={mascotPeek} alt="" className="peek-ear peek-ear-right" />
            <span className="peek-lid peek-lid-left" />
            <span className="peek-lid peek-lid-right" />
          </span>
        )}
      </article>
    );
  }

  // Dashboard campaign card: live campaign data with the creator and
  // facts below the visual. No showcase treatment here.
  return (
    <article className={`hoodie-card campaign-card ${compact ? 'compact' : ''}`}>
      {visual}
      {peek && <img src={mascotPeek} alt="" aria-hidden="true" className="peek-mascot" />}
      <div className="hoodie-body">
        {c ? (<>
          <p className="eyebrow">Creator wallet {shortAddress(c.seller)}</p>
        </>) : (<>
          <p className="eyebrow">Campaign</p>
          <h3>{backendStatus === 'ready' ? 'No campaign in the database yet' : 'Campaign data is not available yet'}</h3>
          <p className="muted">Volume, buyers, and locked funds show here once your preorder is running.</p>
        </>)}
      </div>
    </article>
  );
}

const poses = { key: mascotWaving, hoodie: mascotPointing, parcel: mascotParcel, guard: mascotGuard, celebrate: mascotCelebrate, peek: mascotPeek } as const;
export type MascotPose = keyof typeof poses;
export function Mascot({ className = '', pose = 'key' }: { className?: string; pose?: MascotPose }) {
  const [wiggle, setWiggle] = useState(false);
  return (
    <span className={`mascot-wrap ${className}`}>
      <img src={poses[pose]} alt="Vavia mascot"
        className={`mascot ${wiggle ? 'wiggle' : ''}`}
        onClick={() => { setWiggle(true); window.setTimeout(() => setWiggle(false), 700); }} />
      <span className="sparkle sp1" aria-hidden="true" />
      <span className="sparkle sp2" aria-hidden="true" />
      <span className="sparkle sp3" aria-hidden="true" />
    </span>
  );
}


export type PreorderTicketData = {
  campaign: Campaign; variantName: string; qty: number; total: number;
  receipt: string; tx: string; buyerName: string;
};

// Four keepsake ticket styles, printed like real event tickets: paper
// grain, a security pattern per style, the Vavia wordmark, a perforated
// stub with notches, a barcode from the receipt code, and a distressed
// ink stamp. The buyer picks the style, the PNG follows it.
const TICKET_STYLES = [
  { id: 'peach', name: 'Peach Party', paper: '#fff6e9', paper2: '#ffe8cf', ink: '#33200f', soft: '#8a5a33', stub: '#f04e23', stubInk: '#fff4ea', accent: '#ffb020', stamp: '#15803d', pose: mascotCelebrate },
  { id: 'midnight', name: 'Midnight Gig', paper: '#1d2440', paper2: '#131a33', ink: '#fff3d6', soft: '#aab4e0', stub: '#ffb020', stubInk: '#33200f', accent: '#ff8a3d', stamp: '#7ee2a8', pose: mascotCourier },
  { id: 'mint', name: 'Mint Soda', paper: '#eafff3', paper2: '#c9f5dc', ink: '#123527', soft: '#3f7a5c', stub: '#ff7bac', stubInk: '#fff7fa', accent: '#18b26b', stamp: '#e0457b', pose: mascotWaving },
  { id: 'cherry', name: 'Cherry Cream', paper: '#fff3ec', paper2: '#ffd9c9', ink: '#4a1020', soft: '#9c4a5e', stub: '#c9184a', stubInk: '#ffeef3', accent: '#ff8a3d', stamp: '#7c3aed', pose: mascotParcel },
] as const;

function barcodeBars(seed: string, count: number) {
  let h = 2166136261;
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    h ^= seed.charCodeAt(i % seed.length) + i * 31;
    h = Math.imul(h, 16777619);
    bars.push(1 + ((h >>> 8) % 4));
  }
  return bars;
}

export function PreorderTicket({ data }: { data: PreorderTicketData }) {
  const { say } = useStore();
  const [styleIdx, setStyleIdx] = useState(0);
  const st = TICKET_STYLES[styleIdx];
  const c = data.campaign;
  const image = c.images[0] || productFallback(c.title);
  const pct = c.softUnits ? Math.min(100, Math.round(((c.units + data.qty) / c.softUnits) * 100)) : 0;
  const link = `${window.location.href.split('#')[0]}#/campaign?id=${c.id}`;
  const text = `I joined ${c.title} on Vavia. ${data.qty} x ${data.variantName}, ${fmt(data.total)} XLM locked. Preorder together, or get 100% back. ${link}`;
  const bars = barcodeBars(data.receipt + c.id, 30);

  const download = async () => {
    // Real ticket fonts, not Arial: Sora display, Manrope body, mono
    // for serials, Georgia for the rubber stamp.
    try {
      await Promise.all([
        document.fonts.load('800 48px "Sora Variable"'),
        document.fonts.load('700 30px "Manrope Variable"'),
      ]);
    } catch { /* fall back to system fonts */ }
    const DISPLAY = '"Sora Variable",Sora,Arial,sans-serif';
    const BODY = '"Manrope Variable",Manrope,Arial,sans-serif';
    const MONO = 'ui-monospace,Menlo,Consolas,monospace';
    const dark = st.id === 'midnight';
    const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 630;
    const x = canvas.getContext('2d'); if (!x) return;
    // Backdrop so the ticket shape, notches included, reads as an object.
    x.fillStyle = '#241811'; x.fillRect(0, 0, 1200, 630);
    x.fillStyle = 'rgba(255,176,32,.16)';
    for (let i = 0; i < 26; i++) { x.beginPath(); x.arc(60 + (i * 173) % 1120, 40 + (i * 97) % 550, 5 + (i % 3) * 3, 0, 7); x.fill(); }
    const tx0 = 70, ty0 = 85, tw = 1060, th = 460, stubW = 300, perfX = tx0 + tw - stubW;
    const grad = x.createLinearGradient(tx0, ty0, tx0 + tw, ty0 + th);
    grad.addColorStop(0, st.paper); grad.addColorStop(1, st.paper2);
    x.save();
    x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 42; x.shadowOffsetY = 18;
    x.fillStyle = grad; x.beginPath(); x.roundRect(tx0, ty0, tw, th, 30); x.fill();
    x.restore();
    // Stub colour block, clipped to the ticket outline.
    x.save(); x.beginPath(); x.roundRect(tx0, ty0, tw, th, 30); x.clip();
    x.fillStyle = st.stub; x.fillRect(perfX, ty0, stubW, th);
    // Printed pattern per style, low ink so text stays readable.
    x.globalAlpha = dark ? 0.5 : st.id === 'mint' ? 0.16 : st.id === 'cherry' ? 0.10 : 0.32;
    if (st.id === 'peach') {
      for (let i = 0; i < 90; i++) {
        x.fillStyle = i % 3 ? st.accent : st.stub;
        x.beginPath(); x.arc(tx0 + ((i * 2654435761) % 10000) / 10000 * tw, ty0 + ((i * 40503) % 10000) / 10000 * th, 3 + (i % 4), 0, 7); x.fill();
      }
    } else if (st.id === 'midnight') {
      x.fillStyle = '#ffe9b0';
      for (let i = 0; i < 110; i++) {
        const sx = tx0 + ((i * 149) % tw), sy = ty0 + ((i * 83) % th), r = 1.6 + (i % 3);
        x.beginPath(); x.arc(sx, sy, r, 0, 7); x.fill();
        if (i % 7 === 0) { x.fillRect(sx - r * 3, sy - 0.8, r * 6, 1.6); x.fillRect(sx - 0.8, sy - r * 3, 1.6, r * 6); }
      }
    } else if (st.id === 'mint') {
      x.strokeStyle = st.accent; x.lineWidth = 10;
      for (let d = -th; d < tw; d += 46) { x.beginPath(); x.moveTo(tx0 + d, ty0 + th); x.lineTo(tx0 + d + th, ty0); x.stroke(); }
    } else {
      x.fillStyle = st.stub;
      const cell = 34;
      for (let cx = 0; cx < tw / cell; cx++) for (let cy = 0; cy < th / cell; cy++) {
        if ((cx + cy) % 2 === 0) x.fillRect(tx0 + cx * cell, ty0 + cy * cell, cell, cell);
      }
    }
    x.globalAlpha = 1;
    // Guilloche rings, like security printing on real tickets.
    x.strokeStyle = st.accent; x.globalAlpha = 0.28; x.lineWidth = 1.4;
    for (let r = 26; r < 210; r += 13) { x.beginPath(); x.arc(tx0 + 66, ty0 + th - 30, r, 0, 7); x.stroke(); }
    for (let r = 20; r < 150; r += 12) { x.beginPath(); x.arc(perfX - 40, ty0 + 24, r, 0, 7); x.stroke(); }
    x.globalAlpha = 1;
    // Paper grain: speckles and fibres over the whole ticket.
    for (let i = 0; i < 3200; i++) {
      const gx = tx0 + ((i * 2654435761) % 10000) / 10000 * tw;
      const gy = ty0 + ((i * 40503) % 10000) / 10000 * th;
      x.fillStyle = i % 4 ? 'rgba(60,35,10,.055)' : 'rgba(255,255,255,.10)';
      x.fillRect(gx, gy, 1.6, 1.6);
    }
    x.strokeStyle = 'rgba(90,55,20,.10)'; x.lineWidth = 1;
    for (let i = 0; i < 130; i++) {
      const fx = tx0 + ((i * 197) % tw), fy = ty0 + ((i * 113) % th);
      x.beginPath(); x.moveTo(fx, fy); x.lineTo(fx + 7 + (i % 5) * 3, fy + ((i % 3) - 1) * 3); x.stroke();
    }
    // Dashed printed frame inside the edge.
    x.strokeStyle = dark ? 'rgba(255,243,214,.5)' : 'rgba(90,50,20,.35)';
    x.lineWidth = 2; x.setLineDash([9, 7]);
    x.beginPath(); x.roundRect(tx0 + 16, ty0 + 16, tw - 32, th - 32, 20); x.stroke();
    x.setLineDash([]);
    x.restore();
    // Perforation: punched holes with a lit rim, plus the two notches.
    x.save();
    for (let yy = ty0 + 26; yy < ty0 + th - 12; yy += 30) {
      x.fillStyle = 'rgba(255,255,255,.55)';
      x.beginPath(); x.arc(perfX, yy + 2.4, 7, 0, 7); x.fill();
      x.fillStyle = '#241811';
      x.beginPath(); x.arc(perfX, yy, 7, 0, 7); x.fill();
    }
    x.beginPath(); x.arc(perfX, ty0, 24, 0, 7); x.fill();
    x.beginPath(); x.arc(perfX, ty0 + th, 24, 0, 7); x.fill();
    x.restore();
    const load = (src: string) => new Promise<HTMLImageElement | null>((res) => {
      const im = new Image(); if (!src.startsWith('data:')) im.crossOrigin = 'anonymous';
      im.onload = () => res(im); im.onerror = () => res(null); im.src = src;
    });
    const [img, mascot, logo] = await Promise.all([load(image), load(st.pose), load(wordmark)]);
    if (img) {
      x.save(); x.beginPath(); x.roundRect(tx0 + 40, ty0 + 118, 250, 250, 22); x.clip();
      x.fillStyle = 'rgba(255,255,255,.55)'; x.fillRect(tx0 + 40, ty0 + 118, 250, 250);
      const scale = Math.min(250 / img.naturalWidth, 250 / img.naturalHeight);
      const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
      x.drawImage(img, tx0 + 40 + (250 - w) / 2, ty0 + 118 + (250 - h) / 2, w, h);
      x.restore();
      x.strokeStyle = dark ? 'rgba(255,243,214,.45)' : 'rgba(90,50,20,.30)';
      x.lineWidth = 2; x.setLineDash([7, 6]);
      x.beginPath(); x.roundRect(tx0 + 40, ty0 + 118, 250, 250, 22); x.stroke(); x.setLineDash([]);
    }
    if (mascot) {
      const mh = 178, mw = mh * mascot.naturalWidth / mascot.naturalHeight;
      x.drawImage(mascot, perfX - mw + 26, ty0 + th - mh + 14, mw, mh);
    }
    // The real Vavia wordmark, printed top left.
    if (logo) {
      const lh = 42, lw = lh * logo.naturalWidth / logo.naturalHeight;
      x.save();
      if (dark) x.filter = 'brightness(0) invert(1)';
      x.drawImage(logo, tx0 + 38, ty0 + 30, lw, lh);
      x.restore();
    }
    x.fillStyle = st.soft; x.font = `700 21px ${MONO}`;
    x.fillText(`PREORDER ★ RECEIPT ${data.receipt}`, tx0 + 40, ty0 + 102);
    x.fillStyle = st.ink; x.font = `800 48px ${DISPLAY}`;
    const words = c.title.split(' '); let line = ''; let y = ty0 + 164; const lines: string[] = [];
    for (const w of words) { if (x.measureText(line + ' ' + w).width > 400 && line) { lines.push(line); line = w; } else line = line ? `${line} ${w}` : w; }
    lines.push(line);
    for (const l of lines.slice(0, 3)) { x.fillText(l, tx0 + 322, y); y += 50; }
    x.font = `700 29px ${BODY}`; x.fillStyle = st.soft;
    x.fillText(`${data.qty} x ${data.variantName}`, tx0 + 322, y + 6);
    x.fillText(`by ${creatorName(c)}`, tx0 + 322, y + 42);
    // Progress to the minimum, with a little flag at the end.
    const barX = tx0 + 40, barY = ty0 + th - 82, barW = perfX - tx0 - 110;
    x.fillStyle = 'rgba(127,127,127,.25)'; x.beginPath(); x.roundRect(barX, barY, barW, 16, 8); x.fill();
    x.fillStyle = st.accent; x.beginPath(); x.roundRect(barX, barY, Math.max(26, barW * pct / 100), 16, 8); x.fill();
    x.fillStyle = st.ink; x.font = `800 25px ${BODY}`;
    x.fillText(`${pct}% of minimum. Miss it, 100% back.`, barX, barY + 42);
    // Microtext along the bottom edge, like printed ticket stock.
    x.fillStyle = st.soft; x.globalAlpha = 0.75; x.font = `700 15px ${MONO}`;
    x.fillText('PREORDER TOGETHER OR GET 100% BACK ★ VAVIA ★ '.repeat(2), tx0 + 40, ty0 + th - 24);
    x.globalAlpha = 1;
    // Rubber stamp: double ring, serif ink, distressed with paper flecks.
    x.save(); x.translate(perfX - 142, ty0 + 64); x.rotate(-0.15);
    x.globalCompositeOperation = dark ? 'screen' : 'multiply';
    x.globalAlpha = 0.92;
    x.strokeStyle = st.stamp; x.lineWidth = 4.5;
    x.beginPath(); x.roundRect(-104, -34, 208, 68, 10); x.stroke();
    x.lineWidth = 1.8;
    x.beginPath(); x.roundRect(-95, -26, 190, 52, 7); x.stroke();
    x.fillStyle = st.stamp; x.textAlign = 'center';
    x.font = '900 31px Georgia,"Times New Roman",serif';
    x.fillText('LOCKED IN', 0, 4);
    x.font = '700 14px Georgia,"Times New Roman",serif';
    x.fillText('★ VAVIA ★', 0, 24);
    x.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 260; i++) {
      const fx = -104 + ((i * 173) % 208), fy = -34 + ((i * 97) % 68);
      x.fillStyle = dark ? 'rgba(29,36,64,.85)' : 'rgba(255,246,233,.85)';
      x.fillRect(fx, fy, 2.2, 1.6);
    }
    x.restore(); x.textAlign = 'left';
    // Stub: admit line, locked total, buyer, barcode.
    x.fillStyle = st.stubInk; x.textAlign = 'center';
    x.font = `800 30px ${DISPLAY}`; x.fillText('ADMIT ONE', perfX + stubW / 2, ty0 + 74);
    x.font = `700 20px ${MONO}`; x.fillText('L O C K E D', perfX + stubW / 2, ty0 + 140);
    x.font = `800 52px ${DISPLAY}`; x.fillText(`${fmt(data.total)} XLM`, perfX + stubW / 2, ty0 + 198);
    x.font = `800 25px ${BODY}`; x.fillText(data.buyerName, perfX + stubW / 2, ty0 + 248);
    x.font = `700 21px ${MONO}`; x.fillText(data.receipt, perfX + stubW / 2, ty0 + 282);
    let bx = perfX + 42;
    for (const bw of bars) {
      x.globalAlpha = 0.82 + (bw % 3) * 0.09;
      x.fillStyle = st.stubInk;
      x.fillRect(bx, ty0 + th - 118, bw * 2.4, 72); bx += bw * 2.4 + 4.6; if (bx > perfX + stubW - 46) break;
    }
    x.globalAlpha = 1;
    // Vertical serial on the stub edge.
    x.save(); x.translate(tx0 + tw - 26, ty0 + th / 2); x.rotate(Math.PI / 2);
    x.font = `700 16px ${MONO}`; x.fillStyle = st.stubInk; x.globalAlpha = 0.8;
    x.fillText(`VAVIA ★ ${data.receipt} ★ KEEP THIS TICKET`, 0, 0);
    x.restore(); x.globalAlpha = 1;
    x.textAlign = 'left';
    const a = document.createElement('a');
    a.download = `vavia-ticket-${c.id}-${st.id}.png`; a.href = canvas.toDataURL('image/png'); a.click();
    say('Ticket image downloaded. Show it off.');
  };

  return (
    <div className="ticket-wrap">
      <article className={`preorder-ticket ticket-${st.id}`} aria-label="Your preorder ticket"
        style={{ '--tk-paper': st.paper, '--tk-paper2': st.paper2, '--tk-ink': st.ink, '--tk-soft': st.soft, '--tk-stub': st.stub, '--tk-stub-ink': st.stubInk, '--tk-accent': st.accent, '--tk-stamp': st.stamp } as CSSProperties}>
        <div className="ticket-body">
          <span className="ticket-stamp" aria-hidden="true"><b>Locked in</b><i>★ Vavia ★</i></span>
          <p className="ticket-kicker">
            <img className="ticket-logo" src={wordmark} alt="Vavia" />
            <span>Preorder ★ Receipt {data.receipt}</span>
          </p>
          <div className="ticket-inner">
            <img src={image} alt="" className="ticket-photo" />
            <div className="ticket-words">
              <h3>{c.title}</h3>
              <span>{data.qty} x {data.variantName} by {creatorName(c)}</span>
              <div className="ticket-progress"><i style={{ width: `${Math.max(4, pct)}%` }} /></div>
              <small>{pct}% of minimum. Miss it and buyers get 100% back.</small>
            </div>
            <img src={st.pose} alt="" className="ticket-mascot" aria-hidden="true" />
          </div>
          <p className="ticket-micro" aria-hidden="true">Preorder together or get 100% back ★ Vavia ★ Preorder together or get 100% back ★</p>
        </div>
        <div className="ticket-stub" aria-hidden="false">
          <span className="ticket-admit">Admit one</span>
          <span>Locked<strong>{fmt(data.total)} XLM</strong></span>
          <span>Buyer<strong>{data.buyerName}</strong></span>
          <span className="ticket-barcode" aria-hidden="true">
            {bars.map((bw, i) => <i key={i} style={{ width: bw * 1.6 }} />)}
          </span>
          <small>{data.receipt}</small>
          <span className="ticket-serial" aria-hidden="true">Vavia ★ {data.receipt} ★ Keep this ticket</span>
        </div>
      </article>
      <div className="ticket-style-picker" role="group" aria-label="Ticket style">
        {TICKET_STYLES.map((s, i) => (
          <button key={s.id} type="button" aria-pressed={styleIdx === i}
            className={styleIdx === i ? 'selected' : ''} onClick={() => setStyleIdx(i)}>
            <i style={{ background: `linear-gradient(90deg, ${s.paper2} 55%, ${s.stub} 55%)` }} aria-hidden="true" />
            {s.name}
          </button>
        ))}
      </div>
      <div className="btn-row ticket-actions">
        <button type="button" className="btn btn-primary" onClick={download}>Download ticket image</button>
        <button type="button" className="btn" onClick={async () => {
          if (navigator.share) { try { await navigator.share({ title: c.title, text, url: link }); return; } catch { return; } }
          await navigator.clipboard.writeText(text); say('Ticket text copied.');
        }}>Share ticket</button>
        {data.tx && <a className="btn" href={explorerTx(data.tx)} target="_blank" rel="noreferrer">View transaction</a>}
      </div>
    </div>
  );
}

export function LivePanel({ campaignId, variantId, quantity, campaign, cart, shippingFlat = 0, context = 'campaign', embedded = false }: {
  campaignId?: number; variantId?: number; quantity?: number; campaign?: Campaign;
  // Qty per variant index for contribute_cart; shippingFlat is XLM once
  // per order, never per unit.
  cart?: number[]; shippingFlat?: number;
  context?: 'campaign' | 'buyer' | 'seller'; embedded?: boolean;
} = {}) {
  const { say, backendToken, loadOrders, refresh, roles, orders, profile } = useStore();
  const wallet = useWallet();
  const [id, setId] = useState(campaignId ?? campaign?.id ?? 0);
  const [variant, setVariant] = useState(variantId ?? 0);
  const [qty, setQty] = useState(quantity ?? 1);
  const [busy, setBusy] = useState('');
  const [lastTx, setLastTx] = useState('');
  const [review, setReview] = useState<Record<string, unknown> | null>(null);
  const [alreadyBuyer, setAlreadyBuyer] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [ticket, setTicket] = useState<PreorderTicketData | null>(null);
  const [lockError, setLockError] = useState('');
  const [orderWarning, setOrderWarning] = useState('');
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [popupStep, setPopupStep] = useState<'summary' | 'warning'>('summary');
  const [ticketOpen, setTicketOpen] = useState(false);
  useEffect(() => { if (campaignId) { setId(campaignId); setReview(null); setConfirmed(false); setLockError(''); setOrderWarning(''); setTicket(null); setLastTx(''); setAlreadyBuyer(false); setReceiptOpen(false); setTicketOpen(false); setPopupStep('summary'); } }, [campaignId]);
  useEffect(() => { if (variantId !== undefined) { setVariant(variantId); setConfirmed(false); setLockError(''); } }, [variantId]);
  useEffect(() => { if (quantity) { setQty(quantity); setConfirmed(false); setLockError(''); } }, [quantity]);
  useEffect(() => { setConfirmed(false); setReview(null); }, [shippingFlat, cart?.join(',')]);
  useEffect(() => {
    if (!receiptOpen && !ticketOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) { setReceiptOpen(false); setTicketOpen(false); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [receiptOpen, ticketOpen, busy]);
  // Backend id keys roles and orders; contract id keys every chain call.
  // Legacy rows without contract_campaign_id fall back to the backend id,
  // which is how the first testnet campaigns were numbered.
  const backendId = campaignId ?? campaign?.id ?? id;
  const contractId = campaign?.contractCampaignId ?? (campaign ? backendId : id);
  const variantCount = Math.max(campaign?.variants.length ?? 0, cart?.length ?? 0, variant + 1);
  const qtys = Array.from({ length: variantCount }, (_, i) =>
    cart ? (cart[i] || 0) : (i === variant ? qty : 0));
  const cartUnits = qtys.reduce((a, b) => a + b, 0);
  const cartLines = qtys.map((q, i) => ({ variantId: i, qty: q })).filter((l) => l.qty > 0);
  const valid = Number.isInteger(contractId) && contractId >= 1
    && qtys.length >= 1 && qtys.length <= 8
    && qtys.every((q) => Number.isInteger(q) && q >= 0 && q <= 100)
    && (context !== 'campaign' || cartUnits >= 1);
  const variants = (review?.variants as Array<Record<string, unknown>> | undefined) ?? [];
  // All money in stroops: the receipt total is the signed total.
  const toStroops = (xlm: number) => {
    const text = String(xlm);
    if (!/^\d+(\.\d{1,7})?$/.test(text)) return BigInt(Math.round(xlm * 10_000_000));
    const [whole, frac = ''] = text.split('.');
    return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0'));
  };
  const fmtStroops = (stroops: bigint) => {
    const whole = stroops / 10_000_000n;
    const frac = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
    return frac ? `${whole.toLocaleString('en-US')}.${frac}` : whole.toLocaleString('en-US');
  };
  const priceStroopsOf = (i: number) => variants[i]?.price !== undefined
    ? BigInt(variants[i].price as bigint) : toStroops(campaign?.variants[i]?.price || 0);
  const productStroops = cartLines.reduce((sum, l) => sum + priceStroopsOf(l.variantId) * BigInt(l.qty), 0n);
  // On-chain shipping_flat wins over page data once checked.
  // Flat shipping is once per active buyer: a top-up cart signs product
  // only, and the receipt must show that same total.
  const flatStroops = review?.shipping_flat !== undefined
    ? BigInt(review.shipping_flat as bigint) : toStroops(shippingFlat);
  const shippingStroops = cartUnits > 0 && !alreadyBuyer ? flatStroops : 0n;
  const grandStroops = productStroops + shippingStroops;
  const grandTotal = Number(grandStroops) / 10_000_000;
  const cartLabel = cartLines.map((l) =>
    `${campaign?.variants[l.variantId]?.name || `Variant ${l.variantId + 1}`} x ${l.qty}`).join(', ');

  const statusText = (value: unknown) => {
    // Soroban unit enums can arrive as a number, a numeric string, or a
    // tagged object. Status 0 is Open, never a closed phase named "0".
    const names = ['open', 'cancelled', 'failed', 'production', 'shipped', 'disputed', 'resolved', 'completed'];
    const fromNumber = (n: number) => (Number.isInteger(n) && names[n]) || '';
    if (typeof value === 'number' || typeof value === 'bigint') return fromNumber(Number(value));
    if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      return /^\d+$/.test(text) ? fromNumber(Number(text)) : text;
    }
    if (Array.isArray(value)) return statusText(value[0]);
    if (value && typeof value === 'object') {
      const row = value as Record<string, unknown>;
      return statusText(row.tag ?? row.name ?? row.value ?? Object.values(row)[0] ?? Object.keys(row)[0] ?? '');
    }
    return '';
  };
  const phase = statusText(review?.status) || statusText(campaign?.phase) || 'open';
  const deadline = Number(review?.deadline || 0);
  const now = Math.floor(Date.now() / 1000);
  const afterDeadline = deadline ? now > deadline : (campaign ? campaign.deadlineDays === 0 : false);
  const targetMet = review
    ? Number(review.total_units || 0) >= Number(review.min_units || 0)
      && Number(review.total_raised || 0) >= Number(review.min_raised || 0)
    : campaign ? campaign.units >= campaign.softUnits && campaign.raised >= campaign.softFunds : false;
  const address = wallet?.address || '';
  const sellerAddress = String(review?.seller || campaign?.seller || '');
  const arbiterAddress = String(review?.arbiter || campaign?.arbiter || '');
  const supplierAddress = String(review?.supplier || campaign?.supplier || '');
  const isSeller = Boolean(address && (address === sellerAddress || roles.some((r) => r.role === 'seller' && r.campaign_id === backendId)));
  const isBuyer = Boolean(orders.some((o) => o.campaign_id === backendId) || roles.some((r) => r.role === 'buyer' && r.campaign_id === backendId) || context === 'buyer');
  const isParty = Boolean(address && [sellerAddress, arbiterAddress, supplierAddress].includes(address));
  const inProductionWindow = deadline ? now > deadline && now <= deadline + 7 * 86_400 : afterDeadline;
  const disputeOpenPhase = phase === 'production' || phase === 'shipped'
    || (phase === 'open' && targetMet && deadline > 0 && now > deadline + 7 * 86_400);
  const actions: Array<{ id: LiveAction; label: string; primary?: boolean; show: boolean }> = [
    { id: 'contribute', label: 'Lock my preorder', primary: true, show: context === 'campaign' && phase === 'open' && !afterDeadline && !isParty },
    { id: 'cancel_contribution', label: 'Cancel my order', show: context !== 'seller' && isBuyer && phase === 'open' && !afterDeadline && !targetMet },
    { id: 'claim_refund', label: 'Claim my refund', primary: true, show: context !== 'seller' && isBuyer && (phase === 'cancelled' || phase === 'failed' || (phase === 'open' && afterDeadline && !targetMet)) },
    { id: 'release_production', label: 'Release production money', primary: true, show: isSeller && phase === 'open' && targetMet && inProductionWindow },
    { id: 'confirm_received', label: 'Confirm received', primary: true, show: context !== 'seller' && isBuyer && phase === 'shipped' },
    { id: 'cancel_campaign', label: 'Cancel campaign', show: isSeller && phase === 'open' && !targetMet },
    { id: 'finalize_failed', label: 'Close as failed', show: phase === 'open' && afterDeadline && !targetMet },
    { id: 'dispute', label: 'Open dispute', show: (isBuyer || isSeller) && disputeOpenPhase && !(phase === 'open' && isSeller) },
    { id: 'release_final', label: 'Release final money', show: phase === 'shipped' },
  ];
  const visibleActions = actions.filter((a) => a.show && !(ticket && a.id === 'contribute'));
  const primaryAction = visibleActions.find((a) => a.primary);
  // Why there is nothing to sign, in plain words. A bare "no money
  // action" left people guessing, usually when their own seller
  // wallet was connected.
  const noActionReason = !wallet
    ? 'Connect your Varial wallet first. Then Vavia can show the action for your role in this campaign.'
    : ticket
      ? 'Your preorder is already locked. Your ticket is below, so there is nothing left to sign here.'
      : isParty
        ? 'This wallet is the seller, supplier, or dispute referee for this campaign, so it cannot buy into its own preorder. Connect a different buyer wallet to lock a preorder.'
        : phase !== 'open'
          ? `This campaign is ${phase}, so joining is closed. Nothing can be signed for it right now.`
          : afterDeadline
            ? 'The order deadline has passed, so joining is closed. If the minimum was missed, buyers claim their refund from My orders.'
            : context === 'seller'
              ? 'Nothing needs your signature yet. Release opens after the deadline when the minimum is met, and refunds are claimed by buyers themselves.'
              : 'Nothing needs your signature at this stage. Refund, delivery confirmation, and dispute buttons appear here when the campaign reaches that stage.';
  const fail = (m: string) => { setLockError(m); say(m, 'error'); };

  const friendlyError = (e: unknown) => {
    const raw = e instanceof Error ? e.message : String(e || '');
    const low = raw.toLowerCase();
    if (low.includes('not installed')) return 'Varial is not installed in this browser. Install Varial, switch to Stellar Testnet, then connect again.';
    if (low.includes('testnet') || low.includes('network')) return 'Varial is not on Stellar Testnet. Switch network in Varial, then try again. Nothing was signed.';
    if (low.includes('declined') || low.includes('rejected') || low.includes('user')) return 'Signing was declined in Varial. Nothing was submitted and no money moved.';
    if (low.includes('insufficient') || low.includes('balance') || low.includes('underfunded')) return 'Your testnet wallet does not have enough XLM for this preorder plus the network fee. Top up testnet XLM, then try again.';
    if (low.includes('not found') || low.includes('missing') || low.includes('nonexistent')) return 'This campaign was not found on the Stellar contract. The page data and contract may not match yet, so locking is stopped for safety.';
    if (low.includes('deadline') || low.includes('expired') || low.includes('closed')) return 'This campaign deadline has passed or joining is closed, so the contract will not accept a new preorder.';
    if (low.includes('quota') || low.includes('sold') || low.includes('maximum') || low.includes('full')) return 'This variant or campaign is already full, so the contract will not accept more units.';
    if (low.includes('seller') || low.includes('party') || low.includes('arbiter') || low.includes('supplier')) return 'This wallet is the seller, supplier, or referee for this campaign. Use a different buyer wallet to lock a preorder.';
    if (low.includes('simulation') || low.includes('hosterror') || low.includes('contract')) return 'The Stellar contract rejected this lock during its safety check. Nothing was signed or submitted. Check the variant, quantity, wallet balance, and campaign stage, then tap Check campaign again.';
    return raw || 'Locking failed. Nothing was submitted. Tap Check campaign and read the reason shown here.';
  };
  const reviewLive = async () => {
    if (!wallet) { const m='Connect Varial on Stellar Testnet first.'; fail(m); return; }
    if (!valid) { const m='Pick a campaign and at least one variant quantity first.'; fail(m); return; }
    setLockError(''); setBusy('review'); setConfirmed(false); setPopupStep('summary');
    try {
      const { readCampaign, readContribution } = await import('../lib/stellar');
      const [checked, mine] = await Promise.all([
        readCampaign(contractId, wallet.address),
        readContribution(contractId, wallet.address).catch(() => null),
      ]);
      setReview(checked);
      setAlreadyBuyer(Boolean(mine && Number(mine.qty || 0) > 0 && !mine.cancelled));
      setReceiptOpen(true);
      say('Campaign checked. Agree to the Terms, then tap Continue preorder.', 'success');
    } catch (e) { setReview(null); fail(friendlyError(e)); }
    finally { setBusy(''); }
  };
  const run = async (action: LiveAction) => {
    if (!wallet) { const m='Connect Varial on Stellar Testnet first.'; fail(m); return; }
    if (!valid) { const m='Pick at least one variant quantity first.'; fail(m); return; }
    if (!review) { const m='Lock is not ready yet. Tap Check campaign first, read the summary, then tick the confirmation.'; fail(m); return; }
    if (!confirmed) { const m='Tick the Terms box first, then continue.'; fail(m); return; }
    setLockError(''); setBusy(action);
    try {
      const stellar = await import('../lib/stellar');
      if (action === 'contribute') {
        const r = await stellar.contributeCart(wallet.address, contractId, qtys);
        setLastTx(r.hash); setReceiptOpen(false);
        const locked = r.lockedStroops ?? grandStroops;
        if (locked !== grandStroops) {
          say(`Locked ${fmtStroops(locked)} XLM on Stellar. That differs from the shown ${fmtStroops(grandStroops)} XLM, so keep the transaction hash: ${r.hash}`, 'error');
        }
        const ticketData = campaign ? {
          campaign, variantName: cartLabel, qty: cartUnits,
          total: Number(locked) / 10_000_000,
          buyerName: profile.displayName || shortAddress(wallet.address),
        } : null;
        if (backendToken && locked > 0n) {
          try {
            const mine = await stellar.readContribution(contractId, wallet.address).catch(() => null);
            const cumulativeItems = Array.isArray(mine?.variant_qtys)
              ? mine.variant_qtys.map((q: unknown, variant_id: number) => ({ variant_id, qty: Number(q || 0) })).filter((x: {qty:number}) => x.qty > 0)
              : cartLines.map((l) => ({ variant_id: l.variantId, qty: l.qty }));
            const order = await apiPost('/orders', backendToken, {
              campaign_id: backendId,
              contract_campaign_id: contractId,
              items: cumulativeItems,
              amount_stroops: Number(mine?.amount ?? locked),
              shipping_zone: flatStroops ? 'Flat' : undefined,
              // Backend checks this against the campaign flat amount,
              // even when a returning buyer was not charged it again.
              shipping_stroops: Number(flatStroops),
              tx_hash: r.hash,
            });
            await loadOrders(); await refresh();
            if (ticketData) { setTicketOpen(true); setTicket({ ...ticketData, receipt: String(order.receipt || 'recorded'), tx: r.hash }); }
            say(`Order recorded. Receipt ${order.receipt}. Total signed ${fmtStroops(locked)} XLM.`, 'success');
          } catch {
            const warning = `Your preorder is locked on Stellar, but the order record did not save. Do not lock again. Keep this transaction hash and contact support: ${r.hash}`;
            setOrderWarning(warning);
            if (ticketData) { setTicketOpen(true); setTicket({ ...ticketData, receipt: 'on-chain', tx: r.hash }); }
            say(warning, 'error');
          }
          return;
        }
        if (ticketData) { setTicketOpen(true); setTicket({ ...ticketData, receipt: 'on-chain', tx: r.hash }); }
        say('Preorder confirmed on testnet. Your ticket is ready below.', 'success');
        return;
      }
      const r = await stellar.invokeLive(action, wallet.address, contractId, variant, qty);
      setLastTx(r.hash); setReceiptOpen(false);
      await refresh();
      say('Done on testnet.', 'success');
    } catch (e) { fail(friendlyError(e)); }
    finally { setBusy(''); }
  };
  const line = (label: string, v: unknown) => (
    <div className="receipt-line" key={label}><span>{label}</span><i aria-hidden="true" /><strong>{String(v ?? 'none')}</strong></div>
  );
  const openReceipt = () => { if (review) { setReceiptOpen(true); setLockError(''); } else void reviewLive(); };
  return (
    <section className={`panel live-panel ${embedded ? 'live-embedded' : ''}`}>
      {!embedded && <>
        <p className="eyebrow">Stellar Testnet</p>
        <h3>Check first, then sign</h3>
        <p className="form-note">Only actions for your role and this campaign stage are shown. Nothing signs on the wrong network.</p>
      </>}
      {context === 'campaign' && !embedded && <div className="creator-alert checked-alert" role="note"><strong>Before you lock</strong><ul><li>Trust this creator, or saw this campaign in their official post or bio.</li><li>Vavia gives the contract and tools, and is not responsible for the creator, product, production, or delivery.</li></ul></div>}
      {lockError && <div className="lock-error" role="alert"><strong>Lock could not continue</strong><span>{lockError}</span></div>}
      {orderWarning && <div className="lock-error" role="alert"><strong>Locked on Stellar, order record missing</strong><span>{orderWarning}</span>{lastTx && <a href={explorerTx(lastTx)} target="_blank" rel="noreferrer">View transaction</a>}</div>}
      {busy && <CourierLoader pct={busy === 'review' ? 35 : 70} label={busy === 'review' ? 'Checking the campaign on Stellar Testnet...' : 'Waiting for your Varial signature...'} />}
      {!campaign && (
        <div className="form-grid">
          <label>Contract campaign number<input type="number" min={1} step={1} value={id || ''} onChange={(e) => { setId(Number(e.target.value)); setReview(null); setConfirmed(false); }} /></label>
          <label>Variant number<input type="number" min={0} max={7} step={1} value={variant} onChange={(e) => { setVariant(Number(e.target.value)); setConfirmed(false); }} /></label>
          <label>Quantity<input type="number" min={1} max={100} step={1} value={qty} onChange={(e) => { setQty(Number(e.target.value)); setConfirmed(false); }} /></label>
        </div>
      )}
      <div className="btn-row lock-actions">
        {review && primaryAction ? (
          <>
            <button className="btn btn-primary lock-main" disabled={!!busy} onClick={openReceipt}>
              {primaryAction.label}
            </button>
            <button className="btn lock-secondary" disabled={!!busy || !valid} onClick={openReceipt}>View checked receipt</button>
          </>
        ) : (
          <button className="btn btn-primary lock-main" disabled={!!busy || !valid} onClick={openReceipt}>
            {busy === 'review' ? 'Checking...' : 'Check campaign'}
          </button>
        )}
      </div>
      {visibleActions.length > 0
        ? <p className="lock-ready-hint" id="lock-ready-hint">{!review
            ? 'Step 1: check the campaign. A short summary pops up.'
            : 'Step 2: agree to the Terms in the popup, continue, read Before you lock, then sign in Varial.'}</p>
        : <div className="no-action-alert" role="note"><strong>Nothing to sign with this wallet</strong><span>{noActionReason}</span></div>}
      {receiptOpen && review && createPortal(
        <div className="receipt-overlay" role="presentation" onClick={() => { if (!busy) setReceiptOpen(false); }}>
          <div className="receipt-stage">
            <img className="receipt-mascot" src={mascotParcel} alt="" aria-hidden="true" />
            <div className="receipt-popup" role="dialog" aria-modal="true" aria-label="Checked campaign receipt"
              onClick={(e) => e.stopPropagation()}>
              <button type="button" className="receipt-close" aria-label="Close receipt" disabled={!!busy}
                onClick={() => setReceiptOpen(false)}>×</button>
              <div className="receipt-head">
                <span className="receipt-stamp">CHECKED</span>
                <img className="receipt-logo" src={wordmark} alt="Vavia" />
                <h3>{campaign?.title || `Campaign #${id}`}</h3>
                <p>{popupStep === 'summary' ? 'Short summary. Nothing is signed yet.' : 'One last check before you sign.'}</p>
              </div>
              {popupStep === 'summary' ? (<>
                <div className="receipt-lines">
                  {cartLines.map((l) => line(
                    `${campaign?.variants[l.variantId]?.name || `Variant ${l.variantId + 1}`} x ${l.qty}`,
                    `${fmtStroops(priceStroopsOf(l.variantId))} XLM each, ${fmtStroops(priceStroopsOf(l.variantId) * BigInt(l.qty))} XLM`,
                  ))}
                  {line('Product subtotal', `${fmtStroops(productStroops)} XLM`)}
                  {line('Shipping, flat once', shippingStroops ? `${fmtStroops(shippingStroops)} XLM` : alreadyBuyer ? 'Already paid on your first order' : 'Free')}
                  {line('Minimum', `${String(review.min_units)} units`)}
                  {line('Deadline', deadline ? new Date(deadline * 1000).toLocaleDateString() : 'not set')}
                </div>
                <div className="receipt-total">
                  <span>Total shown</span>
                  <strong><XlmCoin size={20} /> {fmtStroops(grandStroops)} XLM</strong>
                  <small>You sign now: {fmtStroops(grandStroops)} XLM{alreadyBuyer ? ', shipping already paid' : ', shipping included once'}.</small>
                </div>
                {lockError && <div className="lock-error" role="alert"><strong>Could not continue</strong><span>{lockError}</span></div>}
                {visibleActions.length > 0 ? (<>
                  <label className="confirm-line receipt-confirm">
                    <input type="checkbox" checked={confirmed} onChange={(e) => { setConfirmed(e.target.checked); if (e.target.checked) setLockError(''); }} />
                    <span>I agree to the <a href="#/terms" target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Vavia Terms</a> for this preorder.</span>
                  </label>
                  <div className="receipt-actions">
                    {primaryAction?.id === 'contribute' ? (
                      <button className="btn btn-primary receipt-main" disabled={!!busy} onClick={() => {
                        if (!confirmed) { fail('Tick the Terms box first, then tap Continue preorder.'); return; }
                        setLockError(''); setPopupStep('warning');
                      }}>Continue preorder</button>
                    ) : [...visibleActions].sort((a, b) => Number(b.primary || false) - Number(a.primary || false)).map((a) => (
                      <button key={a.id} className={`btn ${a.primary ? 'btn-primary receipt-main' : 'receipt-other'}`} disabled={!!busy} onClick={() => run(a.id)}>
                        {busy === a.id ? 'Signing in Varial...' : a.label}
                      </button>
                    ))}
                    <button type="button" className="receipt-back" disabled={!!busy} onClick={() => setReceiptOpen(false)}>Back to form</button>
                  </div>
                </>) : (<>
                  <div className="no-action-alert" role="note"><strong>Nothing to sign with this wallet</strong><span>{noActionReason}</span></div>
                  <div className="receipt-actions">
                    <button type="button" className="btn btn-primary receipt-main" disabled aria-disabled="true">Continue preorder</button>
                    <button type="button" className="receipt-back" disabled={!!busy} onClick={() => setReceiptOpen(false)}>Back to form</button>
                  </div>
                </>)}
              </>) : (<>
                <div className="creator-alert checked-alert" role="note">
                  <strong>Before you lock</strong>
                  <ul>
                    <li>Trust this creator, or saw this campaign in their official post or bio.</li>
                    <li>Vavia gives the contract and tools, and is not responsible for the creator, product, production, or delivery.</li>
                    <li>Miss the minimum: 100% back. Production money released cannot be pulled back.</li>
                  </ul>
                </div>
                <div className="receipt-total receipt-total-compact">
                  <span>You sign now</span>
                  <strong><XlmCoin size={20} /> {fmtStroops(grandStroops)} XLM</strong>
                  <small>Approve in Varial only if this looks right.</small>
                </div>
                {lockError && <div className="lock-error" role="alert"><strong>Lock could not continue</strong><span>{lockError}</span></div>}
                {busy && busy !== 'review' && <CourierLoader pct={70} label="Waiting for your Varial signature..." />}
                <div className="receipt-actions">
                  <button className="btn btn-primary receipt-main" disabled={!!busy} onClick={() => run('contribute')}>
                    {busy === 'contribute' ? 'Signing in Varial...' : 'Lock my preorder'}
                  </button>
                  <button type="button" className="receipt-back" disabled={!!busy} onClick={() => setPopupStep('summary')}>Back to summary</button>
                </div>
              </>)}
            </div>
          </div>
        </div>, document.body)}
      {ticket && <PreorderTicket data={ticket} />}
      {ticket && ticketOpen && createPortal(
        <div className="receipt-overlay ticket-overlay" role="presentation" onClick={() => setTicketOpen(false)}>
          <div className="ticket-popup" role="dialog" aria-modal="true" aria-label="Your preorder ticket"
            onClick={(e) => e.stopPropagation()}>
            <button type="button" className="receipt-close" aria-label="Close ticket" onClick={() => setTicketOpen(false)}>×</button>
            <h3 className="ticket-popup-title">You are in. Save your ticket.</h3>
            <PreorderTicket data={ticket} />
            <button type="button" className="receipt-back" onClick={() => setTicketOpen(false)}>Done</button>
          </div>
        </div>, document.body)}
      {lastTx && !ticket && <p><a href={explorerTx(lastTx)} target="_blank" rel="noreferrer">View transaction</a></p>}
    </section>
  );
}


export function PageHead({ eyebrow, title, sub, action }: { eyebrow: string; title: string; sub?: string; action?: ReactNode }) {
  return (
    <>
      <div className="page-label" aria-hidden="true"><span>{eyebrow}</span></div>
      <div className="page-head">
        <div><h1 className="page-title">{title}</h1>{sub && <p className="page-sub">{sub}</p>}</div>
        {action && <div className="page-head-action">{action}</div>}
      </div>
    </>
  );
}

const providerLabel = (provider: string) =>
  provider === 'x' ? 'X' : provider.charAt(0).toUpperCase() + provider.slice(1);

// Creator identity for the campaign view, top right: photo, name,
// connected socials, and the Vavia verification badge. The badge
// only turns on after OAuth plus official link confirmation, so an
// unverified creator reads unverified here too.
export function CreatorIdentity({ campaign }: { campaign: Campaign }) {
  const name = creatorName(campaign);
  return (
    <button type="button" className="creator-identity" aria-label={`View public profile of ${name}`}
      onClick={() => { window.location.hash = `/creator?seller=${encodeURIComponent(campaign.seller)}`; }}>
      <Avatar name={name} color={campaign.sellerAvatarColor} image={campaign.sellerAvatarImage} className="creator-pp" />
      <div className="creator-identity-text">
        <strong>{name}</strong>
        {campaign.sellerIdentities.length > 0 && (
          <span className="creator-socials">
            {campaign.sellerIdentities.map((id) => (
              <span key={id.provider}>{providerLabel(id.provider)} @{id.handle.replace(/^@/, '')}</span>
            ))}
          </span>
        )}
        <span className={campaign.identityVerified ? 'vavia-badge verified' : 'vavia-badge'}>
          {campaign.identityVerified ? '✓ Vavia verified' : 'Not verified yet'}
        </span>
      </div>
      <PhasePill phase={campaign.phase} />
    </button>
  );
}
export function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="back-btn" onClick={onClick}><span aria-hidden="true">←</span> {label}</button>;
}
export function PhasePill({ phase }: { phase: string }) {
  return <span className={`phase-pill phase-${phase}`}>{phase}</span>;
}
// Product gallery for the campaign view. The image is the page, not
// a box of text: slides advance on their own, pause on hover or
// focus, and stop entirely for reduced motion.
export function CampaignGallery({ campaign, compact = false }: { campaign: Campaign; compact?: boolean }) {
  const source = campaign.images.length ? campaign.images : [productFallback(campaign.title)];
  // The hoodie example ships three different photos, so the slide
  // visibly changes. Repeating one photo with a zoom only cropped
  // it, and with the zoom gone the slide looked frozen. A seller
  // upload of anything else stays a single honest photo.
  const slides = source.length === 1 && /hoodie/i.test(campaign.title)
    ? [
        { src: source[0], label: 'Front', view: 'full' },
        { src: hoodieFolded, label: 'Folded sleeves', view: 'full' },
        { src: hoodieFront, label: 'Straight front', view: 'full' },
      ]
    : source.map((src, i) => ({ src, label: `Photo ${i + 1}`, view: 'full' }));
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => { setIndex(0); }, [campaign.id, campaign.images.join('|')]);
  useEffect(() => {
    if (slides.length < 2 || paused) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % slides.length), 3000);
    return () => window.clearInterval(timer);
  }, [slides.length, paused]);
  const current = Math.min(index, Math.max(0, slides.length - 1));
  return (
    <div className={`gallery ${compact ? 'gallery-compact' : ''}`} data-slide={current}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <div className="gallery-stage">
        {slides.length ? slides.map((slide, i) => (
          <img key={i} src={slide.src} alt={i === current ? `${campaign.title}, ${slide.label}` : ''}
            aria-hidden={i !== current}
            className={`gallery-slide view-${slide.view} ${i === current ? 'active' : ''}`} />
        )) : <img src={productFallback(campaign.title)} alt={`${campaign.title} product preview`} className="gallery-slide active" />}
        <span className="gallery-shade" aria-hidden="true" />
        <span className="gallery-caption">
          <strong>{campaign.title}</strong>
          <span>{slides[current]?.label || 'Preview'}{slides.length > 1 ? `, ${current + 1} of ${slides.length}` : ''}, {campaign.units}/{campaign.softUnits} units, {campaign.deadlineDays} days left</span>
        </span>
        {slides.length > 1 && (<>
          <button type="button" className="gallery-arrow prev" aria-label="Previous photo"
            onClick={() => setIndex((current - 1 + slides.length) % slides.length)}>‹</button>
          <button type="button" className="gallery-arrow next" aria-label="Next photo"
            onClick={() => setIndex((current + 1) % slides.length)}>›</button>
          <span className="gallery-dots" aria-hidden="true">
            {slides.map((_, i) => <i key={i} className={i === current ? 'active' : ''} />)}
          </span>
        </>)}
      </div>
      {slides.length > 1 && (
        <div className="gallery-thumbs" role="tablist" aria-label="Product photos">
          {slides.map((slide, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === current}
              aria-label={slide.label} className={i === current ? 'active' : ''} onClick={() => setIndex(i)}>
              <img src={slide.src} alt="" className={`view-${slide.view}`} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Courier mascot riding the progress track. Used as the purchase
// loading animation and on the live stream card, so waiting for a
// signature and watching a batch fill share one picture.
export function CourierLoader({ pct, label }: { pct: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="courier" role="status" aria-label={label}>
      <div className="courier-track">
        <span className="courier-fill" style={{ width: `${clamped}%` }} />
        <span className="courier-rider" style={{ left: `${clamped}%` }}>
          <img src={mascotCourier} alt="" aria-hidden="true" />
          <i className="puff p1" aria-hidden="true" /><i className="puff p2" aria-hidden="true" /><i className="puff p3" aria-hidden="true" />
        </span>
        <span className="courier-goal" aria-hidden="true" />
      </div>
      <p className="courier-label">{label}</p>
    </div>
  );
}

// Showcase card, editorial split: the product image on top, every
// word below it on white. Nothing sits on the photo except the
// phase, so buyers read price and progress without a gradient.
export function CampaignCard({ campaign, onOpen, actionLabel = 'View campaign' }: {
  campaign: Campaign; onOpen: () => void; actionLabel?: string;
}) {
  const price = campaign.variants.length ? Math.min(...campaign.variants.map((v) => v.price)) : 0;
  const pct = campaign.softUnits ? Math.min(100, Math.round((campaign.units / campaign.softUnits) * 100)) : 0;
  const name = creatorName(campaign);
  return (
    <article className="show-card">
      <button type="button" className="show-card-main" onClick={onOpen} aria-label={`${actionLabel}: ${campaign.title}`}>
        <span className="show-thumb" aria-hidden="true">
          <img src={campaign.images[0] || productFallback(campaign.title)} alt="" />
          <PhasePill phase={campaign.phase} />
        </span>
        <span className="show-body">
          <span className="show-creator-row">
            <span className="show-creator">
              <Avatar name={name} color={campaign.sellerAvatarColor} image={campaign.sellerAvatarImage} className="chip-avatar" />
              <span>{name}</span>
              {campaign.identityVerified && <i className="show-badge" title="Vavia verified">✓</i>}
            </span>
            <span className="show-days">{campaign.deadlineDays}d left</span>
          </span>
          <strong className="show-title">{campaign.title}</strong>
          <span className="show-progress"><span style={{ width: `${pct}%` }} /></span>
          <span className="show-meta">
            <span><strong>{campaign.units}/{campaign.softUnits}</strong> units</span>
            <span>{pct}% of minimum</span>
            <strong className="show-price"><XlmCoin size={16} /> from {fmt(price)} XLM</strong>
          </span>
        </span>
      </button>
    </article>
  );
}
export function Note({ children }: { children: ReactNode }) {
  return <p className="form-note">{children}</p>;
}

export function Stat({ label, value }: { label: string; value: string }) {
  return <div className="stat"><span>{label}</span><strong>{value}</strong></div>;
}
