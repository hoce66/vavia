import { useState } from 'react';
import { Note, PageHead, WalletButton, go, useWallet } from '../components/ui';
import { apiPost } from '../lib/api';
import Turnstile, { turnstileConfigured } from '../components/Turnstile';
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
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [f, setF] = useState({
    title: '', description: '',
    softUnits: '', hardUnits: '', deadline: '',
    shippingOn: false, shipFlat: '',
  });
  // Free variants: any color, size, or edition name, each with its
  // own price and stock. Buyers can mix them in one cart order.
  const [variants, setVariants] = useState([{ name: '', price: '', quota: '' }]);
  const setVariant = (i: number, k: 'name' | 'price' | 'quota', v: string) =>
    setVariants((prev) => prev.map((row, x) => (x === i ? { ...row, [k]: v } : row)));
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const tomorrow = new Date(); tomorrow.setHours(0, 0, 0, 0); tomorrow.setDate(tomorrow.getDate() + 1);
  const num = (v: string) => Number(v) || 0;
  const field = (label: string, k: keyof typeof f, type = 'text', placeholder = '') => (
    <label>{label}<input type={type} min={type === 'number' ? 0 : k === 'deadline' ? new Date(tomorrow).toISOString().slice(0, 10) : undefined}
      inputMode={k === 'softUnits' || k === 'hardUnits' ? 'numeric' : type === 'number' ? 'decimal' : undefined}
      step={k === 'softUnits' || k === 'hardUnits' ? 1 : type === 'number' ? 'any' : undefined}
      value={f[k] as string}
      placeholder={placeholder} onChange={(e) => set(k, e.target.value)} /></label>
  );
  const cleanVariants = variants.map((row) => ({
    name: row.name.trim(), price: num(row.price), quota: num(row.quota),
  }));
  const variantNames = cleanVariants.map((row) => row.name.toLowerCase());
  const variantsValid = cleanVariants.length >= 1 && cleanVariants.length <= 8
    && cleanVariants.every((row) => row.name && row.name.length <= 80
      && Number.isFinite(row.price) && row.price > 0 && row.price <= 1_000_000
      && Number.isInteger(row.quota) && row.quota >= 1 && row.quota <= 1_000_000)
    && new Set(variantNames).size === variantNames.length;
  const minPrice = cleanVariants.length ? Math.min(...cleanVariants.map((r) => r.price || 0)) : 0;
  const maxPrice = cleanVariants.length ? Math.max(...cleanVariants.map((r) => r.price || 0)) : 0;
  const stockTotal = cleanVariants.reduce((sum, r) => sum + (r.quota || 0), 0);
  const softUnits = num(f.softUnits);
  const hardUnits = num(f.hardUnits);
  const shipFlat = num(f.shipFlat);
  const deadlineTime = f.deadline ? new Date(`${f.deadline}T23:59:59`).getTime() : 0;
  const connected = backendStatus === 'ready' && Boolean(backendToken && wallet);
  const valid = [
    Boolean(f.title.trim() && f.title.trim().length <= 200 && variantsValid),
    Boolean(Number.isInteger(softUnits) && softUnits >= 1 && softUnits <= 1_000_000
      && Number.isInteger(hardUnits) && hardUnits >= softUnits && hardUnits <= 1_000_000
      && deadlineTime >= tomorrow.getTime()),
    Boolean(!f.shippingOn || (f.shipFlat !== '' && Number.isFinite(shipFlat) && shipFlat >= 0 && shipFlat <= 1_000_000)),
    connected && (!turnstileConfigured || Boolean(turnstileToken)),
  ][step];
  const missing = [
    [!f.title.trim() && 'product name',
      cleanVariants.some((r) => !r.name) && 'a name for every variant, like Midnight Navy, size M',
      cleanVariants.some((r) => !(r.price > 0)) && 'price above 0 XLM for every variant',
      cleanVariants.some((r) => !(r.quota >= 1)) && 'stock for every variant',
      new Set(variantNames).size !== variantNames.length && 'different names, two variants cannot share one name'],
    [!(softUnits >= 1) && 'minimum units', !(hardUnits >= Math.max(1, softUnits)) && 'maximum at or above the minimum',
      !(deadlineTime >= tomorrow.getTime()) && 'a deadline from tomorrow on'],
    [f.shippingOn && f.shipFlat === '' && 'flat shipping amount, or turn shipping off'],
    [!connected && 'connect Varial above to save'],
  ][step].filter(Boolean) as string[];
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
    if (!valid) { say('Check the price, whole-unit target, future deadline, and shipping amount first.'); return; }
    setBusy(true);
    try {
      const stellar = await import('../lib/stellar');
      const signed = await stellar.signWalletMessage('Vavia seller survey encryption key v1', wallet.address);
      const sellerKey = deriveSellerKey(signed.bytes, wallet.address);
      await apiPost('/me/encryption-key', backendToken, { public_key: sellerKey.publicKey, fingerprint: sellerKey.fingerprint });
      const saved = await apiPost('/campaigns', backendToken, {
        title: f.title.trim(), description: f.description.trim(),
        soft_units: softUnits, soft_funds_stroops: Math.round(softUnits * minPrice * 10_000_000),
        hard_units: hardUnits, hard_funds_stroops: Math.round(hardUnits * maxPrice * 10_000_000),
        deadline: Math.floor(new Date(`${f.deadline}T23:59:59`).getTime() / 1000),
        phase: 'open',
        image_urls: photos,
        variants: cleanVariants.map((row) => ({
          name: row.name, price: row.price, quota: row.quota, claimed: 0,
        })),
        shipping_enabled: f.shippingOn,
        shipping_flat: f.shippingOn ? num(f.shipFlat) : 0,
        shipping_zones: f.shippingOn ? [{ name: 'Flat', price: num(f.shipFlat) }] : [],
        turnstile_token: turnstileToken,
      });
      await refresh();
      say('Campaign page saved. Share its link with your buyers.');
      go(`/campaign?id=${Number(saved.campaign_id)}`);
    } catch (err) { say(err instanceof Error ? err.message : 'Could not save this campaign page.'); }
    finally { setBusy(false); setTurnstileReset((x) => x + 1); }
  };
  return (
    <section className="section narrow dash-page">
      <PageHead eyebrow="Create" title="Start a preorder" sub="Preview the whole form first. Connect only when you save." />
      {!connected && (
        <div className="panel connect-preview">
          <h3>Preview before you connect</h3>
          <p className="muted">Fill this in freely. Nothing is saved or signed until you connect Varial on the last step and press save.</p>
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
            <label className="wide">Description<textarea value={f.description} placeholder="What buyers get, in plain words." onChange={(e) => set('description', e.target.value)} /></label>
          </div>
          <div className="variant-editor">
            <div className="variant-editor-head">
              <strong>Variants</strong>
              <span>Any color, size, or edition. Buyers can mix them in one order.</span>
            </div>
            {variants.map((row, i) => (
              <div className="variant-row" key={i}>
                <label>Variant name<input type="text" maxLength={80} value={row.name}
                  placeholder="Midnight Navy, size M" aria-label={`Variant ${i + 1} name`}
                  onChange={(e) => setVariant(i, 'name', e.target.value)} /></label>
                <label>Price (XLM)<input type="number" min={0} step="any" inputMode="decimal" value={row.price}
                  placeholder="42" aria-label={`Variant ${i + 1} price`}
                  onChange={(e) => setVariant(i, 'price', e.target.value)} /></label>
                <label>Stock<input type="number" min={1} step={1} inputMode="numeric" value={row.quota}
                  placeholder="40" aria-label={`Variant ${i + 1} stock`}
                  onChange={(e) => setVariant(i, 'quota', e.target.value)} /></label>
                {variants.length > 1 && (
                  <button type="button" className="btn btn-small variant-remove"
                    aria-label={`Remove variant ${row.name || i + 1}`}
                    onClick={() => setVariants((prev) => prev.filter((_, x) => x !== i))}>Remove</button>
                )}
              </div>
            ))}
            {variants.length < 8 && (
              <button type="button" className="btn variant-add"
                onClick={() => setVariants((prev) => [...prev, { name: '', price: '', quota: '' }])}>
                Add another variant
              </button>
            )}
            <p className="muted small">{variants.length} of 8 variants, {stockTotal} units of stock in total.</p>
          </div>
          <div className="photo-upload">
            {photos.length < 3 ? (
              <label className="btn photo-pick">
                Add product photos, up to 3
                <input className="photo-file-input" type="file" accept="image/*" multiple
                  onChange={(e) => { void addPhotos(e.target.files); e.target.value = ''; }} />
              </label>
            ) : <span className="btn photo-pick is-full" aria-disabled="true">3 photos added</span>}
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
          <h3>Target</h3>
          <div className="form-grid">
            {field('Minimum units', 'softUnits', 'number', '20')}
            {field('Maximum units', 'hardUnits', 'number', '100')}
            {field('Order deadline', 'deadline', 'date')}
          </div>
          <Note>Miss the minimum and buyers get 100% back. Vavia takes no fee on a failed campaign.</Note>
        </>)}
        {step === 2 && (<>
          <h3>Delivery</h3>
          <div className="form-grid">
            <label className="wide shipping-toggle"><input type="checkbox" checked={f.shippingOn} onChange={(e) => set('shippingOn', e.target.checked)} /> Charge one flat shipping price for every buyer. Leave off for digital goods or pickup.</label>
            {f.shippingOn && field('Flat shipping (XLM)', 'shipFlat', 'number', '5')}
          </div>
          <Note>Buyer addresses are encrypted in the buyer browser for you only.</Note>
        </>)}
        {step === 3 && (<>
          <h3>Review</h3>
          <div className="review-list">
            <div className="row"><span>Product</span><strong>{f.title || 'Not set'}</strong></div>
            <div className="row"><span>Variants</span><strong>{cleanVariants.map((r) => `${r.name || 'unnamed'} ${r.price || 0} XLM, stock ${r.quota || 0}`).join(' / ')}</strong></div>
            <div className="row"><span>Photos</span><strong>{photos.length} of 3</strong></div>
            <div className="row"><span>Shipping</span><strong>{f.shippingOn ? `${f.shipFlat || 0} XLM flat once per order` : 'Off'}</strong></div>
            <div className="row"><span>Target</span><strong>{f.softUnits || 0} to {f.hardUnits || 0} units</strong></div>
            <div className="row"><span>Deadline</span><strong>{f.deadline || 'Not set'}</strong></div>
            <div className="row"><span>Fee</span><strong>2% on success, paid by seller</strong></div>
          </div>
          {!connected && <><WalletButton stay /><Note>Connect to save. Your entries and photos stay on this page.</Note></>}
          <Turnstile action="create" onToken={setTurnstileToken} resetKey={turnstileReset} />
          <Note>Saving creates your campaign page. Technical details are filled in automatically.</Note>
        </>)}
        {!valid && missing.length > 0 && (
          <p className="wizard-hint" aria-live="polite">Still needed: {missing.join(', ')}.</p>
        )}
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
