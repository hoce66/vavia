import { useEffect, useState } from 'react';
import { Avatar, Note, PageHead, socialProviders, useWallet } from '../components/ui';
import { apiConfigured, apiDelete, apiGet, apiPost } from '../lib/api';
import { shortAddress } from '../lib/config';
import { AVATAR_COLORS, useStore } from '../lib/state';

type Identity = { provider: string; handle: string; display_name: string; profile_url?: string };

export default function Settings() {
  const wallet = useWallet();
  const { profile, saveProfile, backendToken, say } = useStore();
  const [name, setName] = useState(profile.displayName);
  const [color, setColor] = useState(profile.avatarColor);
  const [busy, setBusy] = useState('');
  const [identities, setIdentities] = useState<Identity[]>([]);
  const [configured, setConfigured] = useState<Record<string, boolean>>({});
  useEffect(() => { setName(profile.displayName); setColor(profile.avatarColor); }, [profile.displayName, profile.avatarColor]);
  const load = async () => {
    if (!backendToken) return;
    const [mine, providers] = await Promise.all([
      apiGet('/me/identities', backendToken).catch(() => ({ identities: [] })),
      apiGet('/auth/providers').catch(() => ({ social: {} })),
    ]);
    setIdentities(mine.identities || []);
    setConfigured(Object.fromEntries(Object.entries(providers.social || {})
      .map(([k, v]: [string, any]) => [k, Boolean(v?.configured)])));
  };
  useEffect(() => { void load(); }, [backendToken]);
  const shown = name.trim() || (wallet ? shortAddress(wallet.address) : 'Your name');
  return (
    <section className="section dash-page">
      <PageHead eyebrow="Settings" title="Profile settings" sub="This is how buyers see you on campaigns, comments, and your public creator page." />
      <div className="split settings-grid">
        <form className="panel settings-card" onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) { say('Write a display name first.'); return; }
          setBusy('profile');
          try { await saveProfile({ displayName: name, avatarColor: color }); say('Profile saved.'); }
          catch (err) { say(err instanceof Error ? err.message : 'Profile could not be saved.'); }
          finally { setBusy(''); }
        }}>
          <div className="settings-preview">
            <Avatar name={shown} color={color} className="settings-avatar" />
            <div><strong>{shown}</strong><span>{wallet ? shortAddress(wallet.address) : ''}</span></div>
            <span className="settings-live">Public profile</span>
          </div>
          <label className="settings-field">Display name
            <input value={name} maxLength={40} placeholder="Your name or studio" onChange={(e) => setName(e.target.value)} />
          </label>
          <span className="settings-label">Avatar color</span>
          <span className="color-swatches settings-swatches" role="group" aria-label="Avatar color">
            {AVATAR_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Avatar color ${c}`} aria-pressed={color === c}
                className={color === c ? 'selected' : ''} style={{ background: c }} onClick={() => setColor(c)} />
            ))}
          </span>
          <button className="btn btn-primary" type="submit" disabled={busy === 'profile'}>
            {busy === 'profile' ? 'Saving...' : 'Save profile'}
          </button>
          <Note>Your wallet stays your account. Name and color only change how you appear.</Note>
        </form>
        <div className="panel settings-card">
          <h3>Connected socials</h3>
          <p className="muted">X and YouTube can earn the creator badge after the campaign link is confirmed in your official bio or post. Google and Discord are identity only. Socials never control funds.</p>
          <div className="social-settings">
            {socialProviders.map(([id, label]) => {
              const linked = identities.find((x) => x.provider === id);
              const live = configured[id] === true;
              return (
                <div className="social-setting-row" key={id}>
                  <div>
                    <strong>{label}</strong>
                    <span>{linked ? `@${linked.handle.replace(/^@/, '')}` : live ? 'Not connected' : 'Not live yet'}</span>
                  </div>
                  {linked ? (
                    <button type="button" className="btn btn-small" disabled={busy === id} onClick={async () => {
                      setBusy(id);
                      try {
                        await apiDelete(`/me/identities/${id}`, backendToken);
                        await load(); say(`${label} disconnected.`);
                      } catch (err) { say(err instanceof Error ? err.message : 'Could not disconnect.'); }
                      finally { setBusy(''); }
                    }}>{busy === id ? 'Removing...' : 'Disconnect'}</button>
                  ) : (
                    <button type="button" className="btn btn-small" disabled={!live || busy === id || !apiConfigured} onClick={async () => {
                      setBusy(id);
                      try {
                        const r = await apiPost(`/auth/oauth/${id}/link-start`, backendToken,
                          { return_to: window.location.href.split('#')[0] + '#/settings' });
                        window.location.assign(r.authorize_url);
                      } catch (err) { say(err instanceof Error ? err.message : `${label} is not configured yet.`); setBusy(''); }
                    }}>{busy === id ? 'Opening...' : live ? `Connect ${label}` : 'Not live yet'}</button>
                  )}
                </div>
              );
            })}
          </div>
          <Note>Disconnecting X or YouTube removes badge confirmation until you link and confirm again.</Note>
        </div>
      </div>
    </section>
  );
}
