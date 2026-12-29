import { useEffect, useState } from 'react';
import { Avatar, MASCOT_PPS, Note, PageHead, socialProviders, useWallet } from '../components/ui';
import { apiConfigured, apiDelete, apiGet, apiPost } from '../lib/api';
import { shortAddress } from '../lib/config';
import { AVATAR_COLORS, useStore } from '../lib/state';

type Identity = { provider: string; handle: string; display_name: string; profile_url?: string };

// Shrink in the browser so a phone photo fits the small profile field.
async function galleryPhoto(file: File): Promise<string> {
  // Data URL, not a blob URL: the page CSP only allows data: images.
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally { /* nothing to revoke */ }
}

export default function Settings() {
  const wallet = useWallet();
  const { profile, saveProfile, backendToken, say } = useStore();
  const [name, setName] = useState(profile.displayName);
  const [color, setColor] = useState(profile.avatarColor);
  const [image, setImage] = useState(profile.avatarImage);
  const [busy, setBusy] = useState('');
  const [identities, setIdentities] = useState<Identity[]>([]);
  const [configured, setConfigured] = useState<Record<string, boolean>>({});
  useEffect(() => { setName(profile.displayName); setColor(profile.avatarColor); setImage(profile.avatarImage); }, [profile.displayName, profile.avatarColor, profile.avatarImage]);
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
          try { await saveProfile({ displayName: name, avatarColor: color, avatarImage: image }); say('Profile saved.'); }
          catch (err) { say(err instanceof Error ? err.message : 'Profile could not be saved.'); }
          finally { setBusy(''); }
        }}>
          <div className="settings-preview">
            <Avatar name={shown} color={color} image={image} className="settings-avatar" />
            <div><strong>{shown}</strong><span>{wallet ? shortAddress(wallet.address) : ''}</span></div>
            <span className="settings-live">Public profile</span>
          </div>
          <label className="settings-field">Display name
            <input value={name} maxLength={40} placeholder="Your name or studio" onChange={(e) => setName(e.target.value)} />
          </label>
          <span className="settings-label">Profile picture</span>
          <div className="pp-picker" role="group" aria-label="Profile picture">
            <label className={`pp-choice pp-upload${image.startsWith('data:image/') ? ' selected' : ''}`}>
              {image.startsWith('data:image/')
                ? <img src={image} alt="" />
                : <span className="pp-upload-plus" aria-hidden="true">+</span>}
              <span>Gallery</span>
              <input type="file" accept="image/*" aria-label="Choose a photo from your gallery" onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                try { setImage(await galleryPhoto(file)); }
                catch { say('That photo could not be read. Try another one.'); }
              }} />
            </label>
            {MASCOT_PPS.map(([id, label, src]) => (
              <button key={id} type="button" aria-label={`Mascot picture, ${label}`} aria-pressed={image === id}
                className={`pp-choice${image === id ? ' selected' : ''}`} onClick={() => setImage(id)}>
                <img src={src} alt="" /><span>{label}</span>
              </button>
            ))}
            <button type="button" aria-label="Letter picture" aria-pressed={image === ''}
              className={`pp-choice${image === '' ? ' selected' : ''}`} onClick={() => setImage('')}>
              <span className="pp-letter" style={{ background: color }}>{(shown.charAt(0) || 'V').toUpperCase()}</span>
              <span>Letter</span>
            </button>
          </div>
          <span className="settings-label">Picture background</span>
          <span className="color-swatches settings-swatches" role="group" aria-label="Picture background color">
            {AVATAR_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Background color ${c}`} aria-pressed={color === c}
                className={color === c ? 'selected' : ''} style={{ background: c }} onClick={() => setColor(c)} />
            ))}
          </span>
          <button className="btn btn-primary" type="submit" disabled={busy === 'profile'}>
            {busy === 'profile' ? 'Saving...' : 'Save profile'}
          </button>
          <Note>Your wallet stays your account. Name and picture only change how you appear. A gallery photo is shrunk in your browser before it is saved.</Note>
        </form>
        <div className="panel settings-card">
          <h3>Connected socials</h3>
          <p className="muted">X and YouTube can earn the creator badge after the campaign link is confirmed in your official bio or post. Google and Discord are identity only. Socials never control funds.</p>
          {socialProviders.every(([id]) => configured[id] !== true) && !identities.length && (
            <p className="social-off-note">
              <strong>Social connect is not live yet.</strong> The buttons are off because OAuth
              is not configured on the Vavia server yet. No provider keys are installed, so
              nothing here can link your account today. Your wallet profile above works without it.
            </p>
          )}
          <div className="social-settings">
            {socialProviders.map(([id, label]) => {
              const linked = identities.find((x) => x.provider === id);
              const live = configured[id] === true;
              return (
                <div className="social-setting-row" key={id}>
                  <div>
                    <strong>{label}</strong>
                    <span>{linked ? `@${linked.handle.replace(/^@/, '')}` : live ? 'Not connected' : 'Not live yet, OAuth not configured'}</span>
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
