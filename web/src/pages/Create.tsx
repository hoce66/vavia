import { useEffect, useRef, useState } from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { Note, PageHead, WalletButton, go, useWallet } from '../components/ui';
import { apiPost } from '../lib/api';
import Turnstile, { turnstileConfigured } from '../components/Turnstile';
import { deriveSellerKey, sellerKeyMessage, toHex } from '../lib/crypto';
import { useStore } from '../lib/state';

const steps = ['Product', 'Target', 'Delivery', 'Review'];
const MAX_VARIANTS = 30;
const DAY = 86_400;

// Shopee-style two-tier variations: option groups (colour, size) the
// seller types once, then a matrix row per combination with its own
// price and stock. Photo sits on the first tier (colour), like Shopee.
type Cell = { price: string; stock: string };
const cellKey = (color: string, size: string) => `${color}\u0001${size}`;
const SIZE_PRESETS = ['S', 'M', 'L', 'XL', '2XL', '3XL'];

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
  const { backendToken, backendStatus, say, refresh, campaigns } = useStore();
  const editId = Number(new URLSearchParams(window.location.hash.split('?')[1] || '').get('edit') || 0) || null;
  const editing = editId ? campaigns.find((x) => x.id === editId) || null : null;
  const prefilled = useRef(false);
  const [busy, setBusy] = useState('');
  const [step, setStep] = useState(0);
  const [photos, setPhotos] = useState<string[]>([]);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [colors, setColors] = useState<string[]>([]);
  const [sizes, setSizes] = useState<string[]>([]);
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const [colorPhotos, setColorPhotos] = useState<Record<string, string>>({});
  const [colorInput, setColorInput] = useState('');
  const [sizeInput, setSizeInput] = useState('');
  const [bulk, setBulk] = useState<Cell>({ price: '', stock: '' });
  // Set once create_campaign confirms. From then the form is locked and
  // a retry only re-saves the backend page, never a second campaign.
  const [onChain, setOnChain] = useState<{ contractCampaignId: number; hash: string; termsHashHex: string } | null>(null);
  const cancelledOld = useRef(false);
  const [f, setF] = useState({
    title: '', description: '',
    category: 'physical-size-color' as 'physical-size-color' | 'physical-no-size' | 'digital',
    softUnits: '', hardUnits: '', deadline: '',
    shippingOn: false, shipFlat: '',
  });
  const digital = f.category === 'digital';
  const kind = digital ? 'digital' as const : 'physical' as const;
  const sized = f.category === 'physical-size-color';
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const addOption = (kind: 'color' | 'size', raw: string) => {
    const value = raw.trim().slice(0, 40);
    if (!value) return;
    const list = kind === 'color' ? colors : sizes;
    if (list.some((x) => x.toLowerCase() === value.toLowerCase())) { say(`"${value}" is already added.`); return; }
    (kind === 'color' ? setColors : setSizes)([...list, value]);
    (kind === 'color' ? setColorInput : setSizeInput)('');
  };
  const removeOption = (kind: 'color' | 'size', value: string) =>
    (kind === 'color' ? setColors : setSizes)((p) => p.filter((x) => x !== value));
  const setCell = (color: string, size: string, k: keyof Cell, v: string) =>
    setCells((p) => ({ ...p, [cellKey(color, size)]: { ...(p[cellKey(color, size)] || { price: '', stock: '' }), [k]: v } }));
  const tomorrow = new Date(); tomorrow.setHours(0, 0, 0, 0); tomorrow.setDate(tomorrow.getDate() + 1);
  const maxDeadline = new Date(Date.now() + 45 * DAY * 1000);
  const num = (v: string) => Number(v) || 0;
  const softUnits = num(f.softUnits);
  const hardUnits = num(f.hardUnits);
  const deadlineSecs = f.deadline ? Math.floor(new Date(`${f.deadline}T23:59:59`).getTime() / 1000) : 0;
  const deadlineTime = deadlineSecs * 1000;
  const connected = backendStatus === 'ready' && Boolean(backendToken && wallet);
  useEffect(() => {
    if (!editing || prefilled.current) return;
    prefilled.current = true;
    setF({
      title: editing.title, description: editing.description, category: editing.variantCategory,
      softUnits: String(editing.softUnits), hardUnits: String(editing.hardUnits),
      deadline: editing.deadlineEpoch ? new Date(editing.deadlineEpoch * 1000).toISOString().slice(0, 10) : '',
      shippingOn: editing.shippingEnabled && editing.shippingFlat > 0,
      shipFlat: editing.shippingFlat ? String(editing.shippingFlat) : '',
    });
    const cols = [...new Set(editing.variants.map((v) => v.color || '').filter(Boolean))];
    const szs = [...new Set(editing.variants.map((v) => v.size || (v.color ? '' : v.name)).filter(Boolean))];
    setColors(cols); setSizes(szs);
    setCells(Object.fromEntries(editing.variants.map((v) => [
      cellKey(v.color || '', v.size || (v.color ? '' : v.name)),
      { price: String(v.price), stock: String(v.quota) },
    ])));
    setColorPhotos(Object.fromEntries(editing.variants
      .filter((v) => v.image).map((v) => [v.color || '', v.image as string])));
    setPhotos(editing.images.slice(0, 3));
  }, [editing]);
  const editLocked = Boolean(editing && (editing.buyers > 0 || editing.units > 0));
  const editForeign = Boolean(editing && wallet && editing.seller !== wallet.address);

  // Money as stroops, parsed exactly. A price with more than 7 decimals
  // cannot be represented on-chain, so it is invalid here, not rounded.
  const stroopsOf = (v: string) => {
    const text = v.trim();
    if (!/^\d+(\.\d{1,7})?$/.test(text)) return null;
    const [whole, frac = ''] = text.split('.');
    return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0'));
  };
  const effectiveSizes = sized ? sizes : [];
  const combos = (colors.length ? colors : ['']).flatMap((color) =>
    (effectiveSizes.length ? effectiveSizes : ['']).map((size) => ({ color, size })));
  const variants = combos.map(({ color, size }) => ({
    color, size, name: [color, size].filter(Boolean).join(' / ') || 'Standard',
    price: cells[cellKey(color, size)]?.price || '',
    stock: cells[cellKey(color, size)]?.stock || '',
    image: colorPhotos[color] || '',
  }));
  const parsed = variants.map((v) => ({
    ...v, priceStroops: stroopsOf(v.price), stockUnits: num(v.stock),
  }));
  const totalStock = parsed.reduce((sum, v) => sum + (Number.isInteger(v.stockUnits) ? v.stockUnits : 0), 0);
  const prices = parsed.map((v) => v.priceStroops).filter((x): x is bigint => x !== null && x > 0n);
  const cheapest = prices.length ? prices.reduce((a, b) => (a < b ? a : b)) : 0n;
  const priciest = prices.length ? prices.reduce((a, b) => (a > b ? a : b)) : 0n;
  const shippingStroops = !digital && f.shippingOn ? stroopsOf(f.shipFlat) : 0n;
  // Minimum raise uses the cheapest variant: any mix reaching the unit
  // minimum also reaches this raise. Maximum raise is the product-money
  // ceiling (shipping rides on top in the contract), so it never blocks
  // a legitimate cart before the unit maximum does.
  const minRaised = cheapest * BigInt(Math.max(0, softUnits));
  const maxRaised = priciest * BigInt(Math.max(0, hardUnits));
  const backendSafe = maxRaised <= BigInt(Number.MAX_SAFE_INTEGER);

  const variantValid = (v: typeof parsed[number]) => Boolean(
    v.name && v.name.length <= 80 && v.color.trim().length <= 40 && v.size.trim().length <= 40
    && v.priceStroops !== null && v.priceStroops > 0n && num(v.price) <= 1_000_000
    && Number.isInteger(v.stockUnits) && v.stockUnits >= 1 && v.stockUnits <= 1_000_000,
  );
  const valid = [
    Boolean(f.title.trim() && f.title.trim().length <= 200
      && combos.length >= 1 && combos.length <= MAX_VARIANTS
      && (!sized || (colors.length > 0 && sizes.length > 0)) && parsed.every(variantValid)),
    Boolean(Number.isInteger(softUnits) && softUnits >= 1 && softUnits <= totalStock
      && Number.isInteger(hardUnits) && hardUnits >= softUnits && hardUnits <= totalStock
      && deadlineTime >= tomorrow.getTime() && deadlineSecs <= Math.floor(Date.now() / 1000) + 45 * DAY
      && backendSafe),
    Boolean(digital || !f.shippingOn || (shippingStroops !== null && num(f.shipFlat) <= 1_000_000)),
    connected && (!turnstileConfigured || Boolean(turnstileToken)),
  ][step];
  const missing = [
    [!f.title.trim() && 'product name',
      sized && colors.length === 0 && 'at least one colour',
      sized && sizes.length === 0 && 'at least one size',
      combos.length > MAX_VARIANTS && `at most ${MAX_VARIANTS} combinations, remove some options`,
      parsed.some((v) => !(v.priceStroops && v.priceStroops > 0n)) && 'a price above 0 XLM for every variant, up to 7 decimals',
      parsed.some((v) => !(Number.isInteger(v.stockUnits) && v.stockUnits >= 1)) && 'whole-number stock of at least 1 for every variant'],
    [!(softUnits >= 1) && 'minimum units',
      softUnits > totalStock && `minimum at or below total stock (${totalStock})`,
      !(hardUnits >= Math.max(1, softUnits)) && 'maximum at or above the minimum',
      hardUnits > totalStock && `maximum at or below total stock (${totalStock})`,
      !(deadlineTime >= tomorrow.getTime()) && 'a deadline from tomorrow on',
      deadlineSecs > Math.floor(Date.now() / 1000) + 45 * DAY && 'a deadline within 45 days',
      !backendSafe && 'a smaller price or maximum, the totals are too large to record'],
    [!digital && f.shippingOn && shippingStroops === null && 'flat shipping amount, or turn shipping off'],
    [!connected && 'connect Varial above to save'],
  ][step].filter(Boolean) as string[];

  const field = (label: string, k: keyof typeof f, type = 'text', placeholder = '') => (
    <label>{label}<input type={type}
      min={type === 'number' ? 0 : k === 'deadline' ? tomorrow.toISOString().slice(0, 10) : undefined}
      max={k === 'deadline' ? maxDeadline.toISOString().slice(0, 10) : undefined}
      inputMode={k === 'softUnits' || k === 'hardUnits' ? 'numeric' : type === 'number' ? 'decimal' : undefined}
      step={k === 'softUnits' || k === 'hardUnits' ? 1 : type === 'number' ? 'any' : undefined}
      value={f[k] as string}
      placeholder={placeholder} onChange={(e) => set(k, e.target.value)} /></label>
  );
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

  const addColorPhoto = async (color: string, files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      if (!file.type.startsWith('image/')) throw new Error('Pick an image file.');
      const photo = await photoToDataUrl(file);
      if (photo.length > 450_000) throw new Error('That photo is still too large after resizing.');
      setColorPhotos((p) => ({ ...p, [color]: photo }));
    } catch (err) { say(err instanceof Error ? err.message : 'Could not prepare that photo.'); }
  };

  const submit = async () => {
    if (editLocked) { say('A buyer has already joined, so this campaign can no longer be edited.'); return; }
    if (editForeign) { say('This campaign belongs to another seller wallet.'); return; }
    if (editing && !editing.contractCampaignId) { say('This campaign has no on-chain id to replace yet.'); return; }
    if (!wallet || !connected) { say('Connect Varial first. Your draft stays on this page.'); return; }
    if (!valid) { say('Check the variants, whole-unit target, deadline within 45 days, and shipping amount first.'); return; }
    try {
      const stellar = await import('../lib/stellar');
      let created = onChain;
      if (!created && editing?.contractCampaignId && !cancelledOld.current) {
        // Locked terms live on-chain and cannot be edited in place.
        // Before the first buyer, editing cancels the old campaign and
        // creates a fresh one; the backend then rebinds this same page.
        setBusy('cancel');
        await stellar.invokeLive('cancel_campaign', wallet.address, editing.contractCampaignId, 0, 1, editing.contractAddress || undefined);
        cancelledOld.current = true;
      }
      if (!created) {
        setBusy('key');
        const signed = await stellar.signWalletMessage(sellerKeyMessage(wallet.address), wallet.address);
        const sellerKey = deriveSellerKey(signed.bytes, wallet.address);
        await apiPost('/me/encryption-key', backendToken, { public_key: sellerKey.publicKey, fingerprint: sellerKey.fingerprint });
        // Terms hash binds the page text to the locked contract terms.
        const terms = {
          seller: wallet.address, arbiter: stellar.DEFAULT_ARBITER, supplier: wallet.address,
          title: f.title.trim(), description: f.description.trim(),
          variants: parsed.map((v) => ({ name: v.name, color: v.color, size: v.size, image: v.image, price_stroops: String(v.priceStroops), stock: v.stockUnits })),
          min_units: softUnits, min_raised_stroops: String(minRaised),
          max_units: hardUnits, max_raised_stroops: String(maxRaised),
          deadline: deadlineSecs, production_bps: stellar.PRODUCTION_BPS,
          review_secs: stellar.REVIEW_SECS, ship_secs: stellar.SHIP_SECS,
          shipping_flat_stroops: String(shippingStroops ?? 0n),
          product_kind: kind, variant_category: f.category,
        };
        const termsHash = sha256(new TextEncoder().encode(JSON.stringify(terms)));
        setBusy('chain');
        const result = await stellar.createCampaignOnChain({
          seller: wallet.address,
          variants: parsed.map((v) => ({ priceStroops: v.priceStroops as bigint, maxUnits: v.stockUnits })),
          minUnits: softUnits, minRaisedStroops: minRaised,
          maxUnits: hardUnits, maxRaisedStroops: maxRaised,
          deadline: deadlineSecs, termsHash,
          shippingFlatStroops: shippingStroops ?? 0n,
        });
        created = { ...result, termsHashHex: toHex(termsHash) };
        setOnChain(created);
      }
      setBusy('save');
      const saved = await apiPost('/campaigns', backendToken, {
        ...(editing ? { campaign_id: editing.id } : {}),
        contract_campaign_id: created.contractCampaignId,
        contract_id: stellar.CONTRACT_ID,
        variant_category: f.category,
        contract_tx_hash: created.hash,
        arbiter: stellar.DEFAULT_ARBITER,
        // Chain supplier is None, meaning the seller; backend verifies equality.
        supplier: null,
        terms_hash: created.termsHashHex,
        title: f.title.trim(), description: f.description.trim(),
        product_kind: kind,
        soft_units: softUnits, soft_funds_stroops: Number(minRaised),
        hard_units: hardUnits, hard_funds_stroops: Number(maxRaised),
        deadline: deadlineSecs,
        phase: 'open',
        image_urls: photos,
        variants: parsed.map((v) => ({
          name: v.name, color: v.color, size: v.size, image: v.image,
          price: Number(v.price), quota: v.stockUnits, stock: v.stockUnits, claimed: 0,
          shipping_enabled: !digital && f.shippingOn,
          shipping_flat: !digital && f.shippingOn ? num(f.shipFlat) : 0,
          shipping_zones: !digital && f.shippingOn ? [{ name: 'Flat', price: num(f.shipFlat) }] : [],
        })),
        shipping_enabled: !digital && f.shippingOn,
        shipping_flat: !digital && f.shippingOn ? num(f.shipFlat) : 0,
        shipping_zones: !digital && f.shippingOn ? [{ name: 'Flat', price: num(f.shipFlat) }] : [],
        turnstile_token: turnstileToken,
      });
      await refresh();
      say(editing ? `Campaign updated on Stellar, new contract campaign ${created.contractCampaignId}. The page link stays the same.` : `Campaign live on Stellar, contract campaign ${created.contractCampaignId}. Share its link with your buyers.`, 'success');
      go(`/campaign?id=${Number(saved.campaign_id)}`);
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Could not create this campaign.';
      say(onChain
        ? `Campaign ${onChain.contractCampaignId} is already on Stellar, but its page did not save: ${raw} Press save again to retry the page only. Do not create a second campaign.`
        : raw, 'error');
    } finally { setBusy(''); setTurnstileReset((x) => x + 1); }
  };

  const optionGroups: Array<['size' | 'color', string, string[], string,
    React.Dispatch<React.SetStateAction<string>>, string]> = sized
    ? [['size', 'Size', sizes, sizeInput, setSizeInput, 'S, M, L, XL...'],
       ['color', 'Colour', colors, colorInput, setColorInput, 'Midnight navy, Bone, Moss...']]
    : [['color', digital ? 'Edition' : 'Colour / edition', colors, colorInput, setColorInput,
        digital ? 'Standard, Deluxe...' : 'Midnight navy, Bone, Moss...']];
  const busyLabel = busy === 'cancel' ? 'Sign cancelling the old campaign in Varial...'
    : busy === 'key' ? 'Signing seller key...'
    : busy === 'chain' ? 'Sign create campaign in Varial...'
      : busy === 'save' ? 'Saving campaign page...' : '';
  return (
    <section className="section narrow dash-page">
      {editing
        ? <PageHead eyebrow="Edit campaign" title="Edit your preorder" sub="No buyer has joined yet, so everything can still change." />
        : <PageHead eyebrow="Create" title="Start a preorder" sub="Preview the whole form first. Connect only when you save." />}
      {editLocked && <div className="panel"><h3>Editing is locked</h3><p className="muted">A buyer has already joined this campaign. Price, stock, target, deadline, and shipping stay exactly as buyers saw them.</p></div>}
      {editForeign && <div className="panel"><h3>Another seller campaign</h3><p className="muted">Connect the seller wallet that created this campaign to edit it.</p></div>}
      {editing && !editLocked && !editForeign && <div className="panel"><h3>How editing works</h3><p className="muted">Title, description, photos, variants, price, stock, target, deadline, and shipping can all change because no buyer has joined. Saving signs two Varial transactions: cancel the old on-chain campaign, then create the edited one. This page and its link stay the same.</p></div>}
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
        <fieldset className="wizard-fieldset" disabled={Boolean(onChain) || Boolean(busy)}>
        {step === 0 && (<>
          <h3>What are you making?</h3>
          <div className="kind-picker kind-picker-3" role="group" aria-label="Product category">
            {([
              ['physical-size-color', 'Physical, size and colour', 'Clothing and anything with sizes. Add sizes and colours once, Vavia builds the matrix, like Shopee.'],
              ['physical-no-size', 'Physical, no size', 'One kind of thing, or colour and edition only. No size is forced on your product.'],
              ['digital', 'Digital product', 'A download, link, code, or file. No shipping, no buyer address, delivery card after the minimum.'],
            ] as const).map(([category, title, blurb]) => (
              <button type="button" key={category}
                className={`kind-card ${f.category === category ? 'selected' : ''}`}
                aria-pressed={f.category === category}
                onClick={() => setF((p) => ({ ...p, category, shippingOn: category === 'digital' ? false : p.shippingOn }))}>
                <strong>{title}</strong><span>{blurb}</span>
              </button>
            ))}
          </div>
          <div className="form-grid">
            {field('Product name', 'title', 'text', 'Your product name')}
            <label className="wide">Description<textarea value={f.description} placeholder="What buyers get, in plain words." onChange={(e) => set('description', e.target.value)} /></label>
          </div>
          <h4>Variations</h4>
          <p className="muted small">{sized
            ? <>Like Shopee: type your sizes and colours once, Vavia builds every combination below.
              Each combination gets its own price and stock, up to {MAX_VARIANTS} combinations
              (for example 5 sizes by 6 colours). Buyers pick a size first, then a colour.</>
            : digital
              ? <>Add editions only if buyers choose between them, for example Standard and Deluxe.
                Leave it empty for one digital product. Each edition gets its own price and stock.</>
              : <>Add colours or editions only if buyers choose between them. Leave it empty for one
                single product. Each option gets its own price and stock.</>}</p>
          {optionGroups.map(
            ([kind, label, list, input, setInput, placeholder]) => (
            <div className="option-group" key={kind}>
              <span className="option-label">{label}{!sized && <small> optional</small>}</span>
              <div className="option-chips">
                {list.map((value) => (
                  <span className="option-chip" key={value}>{value}
                    <button type="button" aria-label={`Remove ${value}`}
                      onClick={() => removeOption(kind, value)}>×</button>
                  </span>
                ))}
                <span className="option-add">
                  <input type="text" maxLength={40} value={input} placeholder={placeholder}
                    aria-label={`Add ${label.toLowerCase()} option`}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOption(kind, input); } }} />
                  <button type="button" className="btn btn-small" onClick={() => addOption(kind, input)}>Add</button>
                </span>
              </div>
              {kind === 'size' && (
                <div className="option-presets">
                  {SIZE_PRESETS.filter((x) => !sizes.includes(x)).map((x) => (
                    <button type="button" key={x} className="preset-chip" onClick={() => addOption('size', x)}>+ {x}</button>
                  ))}
                </div>
              )}
            </div>
          ))}
          {(<>)
            <div className="matrix-tools">
              <span>Set all at once</span>
              <input type="number" min={0} step="any" inputMode="decimal" placeholder="Price XLM" aria-label="Price for all combinations"
                value={bulk.price} onChange={(e) => setBulk((b) => ({ ...b, price: e.target.value }))} />
              <input type="number" min={1} step={1} inputMode="numeric" placeholder="Stock" aria-label="Stock for all combinations"
                value={bulk.stock} onChange={(e) => setBulk((b) => ({ ...b, stock: e.target.value }))} />
              <button type="button" className="btn btn-small" onClick={() => setCells((p) => {
                const next = { ...p };
                for (const { color, size } of combos) {
                  const key = cellKey(color, size);
                  next[key] = {
                    price: bulk.price || next[key]?.price || '',
                    stock: bulk.stock || next[key]?.stock || '',
                  };
                }
                return next;
              })}>Apply to all</button>
            </div>
            {combos.length > MAX_VARIANTS && (
              <p className="wizard-hint">{combos.length} combinations is over the {MAX_VARIANTS} limit.
                Remove some colours or sizes.</p>
            )}
            <div className="variant-matrix" role="table" aria-label="Variation combinations">
              <div className="matrix-head" role="row">
                <span>Variant</span><span>Price</span><span>Stock</span><span>Photo</span>
              </div>
              {variants.map((v) => (
                <div className="matrix-row" role="row" key={cellKey(v.color, v.size)}>
                  <strong>{v.name}</strong>
                  <input type="number" min={0} step="any" inputMode="decimal" placeholder="42"
                    aria-label={`Price for ${v.name}`} value={v.price}
                    onChange={(e) => setCell(v.color, v.size, 'price', e.target.value)} />
                  <input type="number" min={1} step={1} inputMode="numeric" placeholder="50"
                    aria-label={`Stock for ${v.name}`} value={v.stock}
                    onChange={(e) => setCell(v.color, v.size, 'stock', e.target.value)} />
                  <label className="matrix-photo" title={v.color ? `Photo for ${v.color}, shown on every ${v.color} size` : 'Photo for this variant'}>
                    {v.image
                      ? <img src={v.image} alt={`${v.name} photo`} />
                      : <span>+ Photo</span>}
                    <input className="photo-file-input" type="file" accept="image/*"
                      aria-label={`Photo for ${v.color || v.name}`}
                      onChange={(e) => { void addColorPhoto(v.color, e.target.files); e.target.value = ''; }} />
                  </label>
                </div>
              ))}
            </div>
            <p className="muted small">{combos.length} of {MAX_VARIANTS} combinations.
              A photo belongs to its colour, so every size of that colour shows it, like Shopee.
              Stock 0 is not allowed here; remove the option instead of selling a combination you cannot make.</p>
          </>)}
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
          <Note>Total stock across variants is {totalStock}. The minimum and maximum cannot pass it, and the deadline is at most 45 days out. The minimum counts product money only, never shipping. Miss it and buyers can claim back 100% of product money plus shipping locked; network fees are not refunded. Vavia takes no fee on a failed campaign.</Note>
        </>)}
        {step === 2 && (<>
          <h3>Delivery</h3>
          {digital ? (<>
            <p className="muted">This is a digital product, so shipping is off and buyers never share an address.
              After the minimum is reached, you save a delivery card (a private link, instructions, or a unique code per buyer)
              in your Selling page and release it. Each buyer opens it from My orders.</p>
            <Note>Do not put the download link or codes in the public description. They belong in the private delivery card.</Note>
          </>) : (<>
            <div className="form-grid">
              <label className="wide shipping-toggle"><input type="checkbox" checked={f.shippingOn} onChange={(e) => set('shippingOn', e.target.checked)} /> Charge one flat shipping price per order, whatever the quantity or variants. Leave off for pickup only.</label>
              {f.shippingOn && field('Flat shipping per order (XLM)', 'shipFlat', 'number', '5')}
            </div>
            <Note>Shipping locks in the contract with the order, charged once per buyer. Buyer addresses are encrypted in the buyer browser for you only, and only after the minimum is reached and production starts.</Note>
          </>)}
        </>)}
        {step === 3 && (<>
          <h3>Review</h3>
          <div className="review-list">
            <div className="row"><span>Product</span><strong>{f.title || 'Not set'}</strong></div>
            {parsed.map((v, i) => (
              <div className="row" key={i}><span>Variant {i + 1}</span><strong>{v.name || 'Not set'}, {v.price || '0'} XLM, stock {v.stock || '0'}</strong></div>
            ))}
            <div className="row"><span>Photos</span><strong>{photos.length} of 3</strong></div>
            <div className="row"><span>Product type</span><strong>{digital ? 'Digital, delivery card after the minimum' : sized ? 'Physical with size and colour, shipped or pickup' : 'Physical without size, shipped or pickup'}</strong></div>
            <div className="row"><span>Shipping</span><strong>{digital ? 'Off, digital product' : f.shippingOn ? `${f.shipFlat || 0} XLM flat per order` : 'Off'}</strong></div>
            <div className="row"><span>Target</span><strong>{f.softUnits || 0} to {f.hardUnits || 0} units</strong></div>
            <div className="row"><span>Deadline</span><strong>{f.deadline || 'Not set'}</strong></div>
            <div className="row"><span>Release</span><strong>60% production, rest after delivery, 7 day review, ship within 14 days</strong></div>
            <div className="row"><span>Fee</span><strong>2% on success, paid by seller</strong></div>
            {onChain && <div className="row"><span>On Stellar</span><strong>Contract campaign {onChain.contractCampaignId}</strong></div>}
          </div>
          <Note>{onChain
            ? 'This campaign is already created on Stellar and the form is locked. Saving again only retries the campaign page.'
            : 'Saving signs create campaign in Varial first, then saves your campaign page with its contract campaign id. Price, stock, target, deadline, and shipping lock on-chain and cannot be edited after.'}</Note>
        </>)}
        </fieldset>
        {step === 3 && !connected && <><WalletButton stay /><Note>Connect to save. Your entries and photos stay on this page.</Note></>}
        {step === 3 && <Turnstile action="create" onToken={setTurnstileToken} resetKey={turnstileReset} />}
        {!valid && missing.length > 0 && (
          <p className="wizard-hint" aria-live="polite">Still needed: {missing.join(', ')}.</p>
        )}
        <div className="wizard-actions">
          {step > 0 && <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => setStep(step - 1)}>Back</button>}
          <button className="btn btn-primary" type="submit" disabled={Boolean(busy) || !valid || editLocked || editForeign}>
            {busyLabel || (step < 3 ? `Continue to ${steps[step + 1]}` : onChain ? 'Retry saving campaign page' : editing ? 'Cancel old, create edited campaign' : 'Create on Stellar and save')}
          </button>
        </div>
      </form>
    </section>
  );
}
