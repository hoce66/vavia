import { useState } from 'react';
import { Note, PageHead, WalletButton, go, useWallet } from '../components/ui';
import { apiPost } from '../lib/api';
import { deriveSellerKey } from '../lib/crypto';
import { useStore } from '../lib/state';

const steps = ['Product', 'Target', 'Delivery', 'Review'];

async function photoToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser could not prepare the photo.');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.78);
}

export default function Create() {
  const wallet = useWallet();
  const { backendToken, backendStatus, say, refresh } = useStore();
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const [photos, setPhotos] = useState<string[]>([]);
  const [f, setF] = useState({
    campaignId: '', title: '', description: '', supplier: '', arbiter: '', price: '',
    softUnits: '', hardUnits: '', variant: '', deadline: '', shipsBy: '', reviewDays: '7',
    termsHash: '', shippingOn: false, shipLocal: '', shipRegional: '', shipInternational: '', officialLinkUrl: '',
  });
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const num = (v: string) => Number(v) || 0;
  const field = (label: string, k: keyof typeof f, type = 'text', placeholder = '') => (
    <label>{label}<input type={type} min={type === 'number' ? 0 : undefined} value={f[k] as string}
      placeholder={placeholder} onChange={(e) => set(k, e.target.value)} /></label>
  );
  const connected = backendStatus === 'ready' && Boolean(backendToken && wallet);
  const valid = [
    Boolean(f.title.trim() && f.variant.trim() && num(f.price) > 0),
    Boolean(num(f.campaignId) >= 1 && num(f.softUnits) >= 1 && num(f.hardUnits) >= num(f.softUnits)
      && f.arbiter.trim() && /^[0-9a-fA-F]{64}$/.test(f.termsHash.trim()) && f.deadline),
    Boolean(f.shipsBy.trim() && (!f.shippingOn || (f.shipLocal !== '' && f.shipRegional !== '' && f.shipInternational !== ''))),
    connected,
  ][step];
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const room = 3 - photos.length;
    if (room <= 0) { say('Three product photos maximum. Remove one first.'); return; }
    try {
      const picked = Array.from(files).slice(0, room);
      if (picked.some((file) => !file.type.startsWith('image/'))) throw new Error('Pick image files only.');
      const prepared = await Promise.all(picked.map(photoToDataUrl));
      if (prepared.some((photo) => photo.length > 450_000)) throw new Error('One photo is still too large after resizing. Pick a smaller image.');
      setPhotos((p) => [...p, ...prepared].slice(0, 3));
      if (files.length > room) say('Only the first three photos were kept.');
    } catch (err) { say(err instanceof Error ? err.message : 'Could not prepare those photos.'); }
  };
  const submit = async () => {
    if (!wallet || !connected) { say('Connect Varial first. Your draft stays on this page.'); return; }
    setBusy(true);
    try {
      const stellar = await import('../lib/stellar');
      const signed = await stellar.signWalletMessage('Vavia seller survey encryption key v1', wallet.address);
      const sellerKey = deriveSellerKey(signed.bytes, wallet.address);
      await apiPost('/me/encryption-key', backendToken, { public_key: sellerKey.publicKey, fingerprint: sellerKey.fingerprint });
      const price = num(f.price);
      const softUnits = num(f.softUnits);
      const hardUnits = num(f.hardUnits);
      await apiPost('/campaigns', backendToken, {
        campaign_id: num(f.campaignId), supplier: f.supplier || null, arbiter: f.arbiter.trim(),
        title: f.title.trim(), description: f.description.trim(), terms_hash: f.termsHash.trim(),
        soft_units: softUnits, soft_funds_stroops: Math.round(softUnits * price * 10_000_000),
        hard_units: hardUnits, hard_funds_stroops: Math.round(hardUnits * price * 10_000_000),
        deadline: Math.floor(new Date(`${f.deadline}T23:59:59`).getTime() / 1000),
        ships_by: f.shipsBy.trim(), review_days: num(f.reviewDays) || 7, phase: 'open',
        official_link_url: f.officialLinkUrl.trim() || null,
        image_urls: photos,
        variants: [{
          name: f.variant.trim(), price, quota: hardUnits, claimed: 0,
          shipping_enabled: f.shippingOn,
          shipping_zones: f.shippingOn ? [
            { name: 'Local', price: num(f.shipLocal) },
            { name: 'Regional', price: num(f.shipRegional) },
            { name: 'International', price: num(f.shipInternational) },
          ] : [],
        }],
        shipping_enabled: f.shippingOn,
        shipping_zones: f.shippingOn ? [
          { name: 'Local', price: num(f.shipLocal) },
          { name: 'Regional', price: num(f.shipRegional) },
          { name: 'International', price: num(f.shipInternational) },
        ] : [],
      });
      await refresh();
      say('Campaign page saved. Share its link with your buyers.');
      go(`/campaign?id=${num(f.campaignId)}`);
    } catch (err) { say(err instanceof Error ? err.message : 'Could not save this campaign page.'); }
    finally { setBusy(false); }
  };
  return (
    <section className="section narrow dash-page">
      <PageHead eyebrow="Create" title="Start a preorder" sub="Preview the whole form first. Connect only when you save." />
      {!connected && (
        <div className="panel connect-preview">
          <h3>Preview before you connect</h3>
          <p className="muted">Fill this in freely. Nothing is saved or signed until you connect Varial and press save on the last step.</p>
          <WalletButton stay />
        </div>
      )}
      <ol className="wizard-steps" aria-label="Create steps">
        {steps.map((s, i) => (
          <li key={s} className={i === step ? 'active' : i < step ? 'done' : ''}>
            <button type="button" disabled={i > step} onClick={() => setStep(i)}><span>{i < step ? '✓' : i + 1}</span>{s}</button>
          </li>
        ))}
      </ol>
      <form className="panel wizard-panel" onSubmit={(e) => { e.preventDefault(); if (step < 3) { if (valid) setStep(step + 1); } else void submit(); }}>
        {step === 0 && (<>
          <h3>What are you making?</h3>
          <div className="form-grid">
            {field('Product name', 'title', 'text', 'Your product name')}
            {field('Variant', 'variant', 'text', 'Size M, paperback, vinyl...')}
            <label className="wide">Description<textarea value={f.description} placeholder="What buyers get, in plain words." onChange={(e) => set('description', e.target.value)} /></label>
            {field('Price (XLM)', 'price', 'number', 'XLM amount')}
          </div>
          <div className="photo-upload">
            <label className="btn photo-pick">
              Add product photos, up to 3
              <input type="file" accept="image/*" multiple disabled={photos.length >= 3}
                onChange={(e) => { void addPhotos(e.target.files); e.target.value = ''; }} />
            </label>
            <span className="muted small">{photos.length} of 3 added. Buyers slide through these on your campaign page.</span>
            {photos.length > 0 && (
              <div className="photo-preview-row">
                {photos.map((photo, i) => (
                  <figure key={i}>
                    <img src={photo} alt={`Product photo ${i + 1}`} />
                    <span className="photo-actions">
                      {i === 0
                        ? <span className="cover-tag">Thumbnail</span>
                        : <button type="button" className="btn btn-small" onClick={() => setPhotos((p) => [p[i], ...p.filter((_, x) => x !== i)])}>Use as thumbnail</button>}
                      <button type="button" className="btn btn-small" onClick={() => setPhotos((p) => p.filter((_, x) => x !== i))}>Remove</button>
                    </span>
                  </figure>
                ))}
              </div>
            )}
          </div>
          <Note>Photos are resized in this browser before saving. Do not upload private documents.</Note>
        </>)}
        {step === 1 && (<>
          <h3>Target and people</h3>
          <div className="form-grid">
            {field('On-chain campaign number', 'campaignId', 'number', 'From the contract')}
            {field('Minimum units', 'softUnits', 'number', '0')}
            {field('Maximum units', 'hardUnits', 'number', '0')}
            {field('Order deadline', 'deadline', 'date')}
            {field('Dispute review days', 'reviewDays', 'number', '7')}
            {field('Supplier Stellar address, optional', 'supplier', 'text', 'G...')}
            {field('Dispute referee Stellar address', 'arbiter', 'text', 'G...')}
            <label className="wide">Terms fingerprint, 64 hex characters<input value={f.termsHash} placeholder="64 character hex" onChange={(e) => set('termsHash', e.target.value)} /></label>
          </div>
          <Note>Honest limit: this page saves the public campaign page. It does not create the Stellar contract campaign for you yet, so use the number from a campaign already created in the contract. Miss the minimum: zero fee, full refunds.</Note>
        </>)}
        {step === 2 && (<>
          <h3>Delivery</h3>
          <div className="form-grid">
            {field('Ships by', 'shipsBy', 'text', 'Month and year, or a date')}
            <label className="wide shipping-toggle"><input type="checkbox" checked={f.shippingOn} onChange={(e) => set('shippingOn', e.target.checked)} /> Charge shipping by zone. Leave off for digital goods or pickup.</label>
            {f.shippingOn && <>{field('Local (XLM)', 'shipLocal', 'number', '0')}{field('Regional (XLM)', 'shipRegional', 'number', '0')}{field('International (XLM)', 'shipInternational', 'number', '0')}</>}
            <label className="wide">Official bio/post URL, optional<input value={f.officialLinkUrl} placeholder="https://x.com/yourhandle/status/..." onChange={(e) => set('officialLinkUrl', e.target.value)} /></label>
          </div>
          <Note>Buyer addresses are encrypted in the buyer browser for you only. The official link helps prove the campaign is really yours.</Note>
        </>)}
        {step === 3 && (<>
          <h3>Review</h3>
          <div className="review-list">
            <div className="row"><span>Product</span><strong>{f.title || 'Not set'}, {f.variant || 'no variant'}</strong></div>
            <div className="row"><span>Photos</span><strong>{photos.length} of 3</strong></div>
            <div className="row"><span>Price</span><strong>{f.price || '0'} XLM{f.shippingOn ? ` + shipping ${f.shipLocal || 0}/${f.shipRegional || 0}/${f.shipInternational || 0}` : ', shipping off'}</strong></div>
            <div className="row"><span>Target</span><strong>{f.softUnits || 0} to {f.hardUnits || 0} units</strong></div>
            <div className="row"><span>Deadline</span><strong>{f.deadline || 'Not set'}</strong></div>
            <div className="row"><span>Ships by</span><strong>{f.shipsBy || 'Not set'}</strong></div>
            <div className="row"><span>Fee</span><strong>2% on success, paid by seller</strong></div>
          </div>
          {!connected && <><WalletButton stay /><Note>Connect to save. Your entries and photos stay on this page.</Note></>}
          <Note>Saving registers this page and your seller encryption public key. It does not create a new contract campaign.</Note>
        </>)}
        <div className="wizard-actions">
          {step > 0 && <button type="button" className="btn" onClick={() => setStep(step - 1)}>Back</button>}
          <button className="btn btn-primary" type="submit" disabled={busy || !valid}>
            {busy ? 'Saving...' : step < 3 ? `Continue to ${steps[step + 1]}` : 'Save campaign page'}
          </button>
        </div>
      </form>
    </section>
  );
}
