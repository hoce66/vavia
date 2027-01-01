import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Avatar, BackendRequired, CourierLoader, Note, PageHead, productFallback } from '../components/ui';
import { apiGet } from '../lib/api';
import { fmt, useStore } from '../lib/state';

type Backdrop = 'studio' | 'midnight' | 'transparent';
type ChatLine = { id: string; body: string; author_name: string; author_avatar_color?: string; author_avatar_image?: string; is_creator: boolean };

function campaignIdFromHash() {
  const query = window.location.hash.split('?')[1] || '';
  const id = Number(new URLSearchParams(query).get('id'));
  return Number.isInteger(id) && id > 0 ? id : null;
}

export default function Overlay() {
  const { campaigns, c: featured, say } = useStore();
  const [selectedId, setSelectedId] = useState<number | null>(() => campaignIdFromHash());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerIndex, setPickerIndex] = useState(0);
  const pickerRef = useRef<HTMLDivElement>(null);
  const pickerSearchRef = useRef<HTMLInputElement>(null);
  const c = campaigns.find((x) => x.id === selectedId) || featured;
  const [qr, setQr] = useState('');
  const [backdrop, setBackdrop] = useState<Backdrop>('studio');
  const [showChat, setShowChat] = useState(true);
  const [slide, setSlide] = useState(0);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const link = c ? `${window.location.href.split('#')[0]}#/campaign?id=${c.id}` : '';
  const overlayLink = c ? `${window.location.href.split('#')[0]}#/overlay?id=${c.id}` : '';
  const pickerShown = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return campaigns;
    return campaigns.filter((x) => x.title.toLowerCase().includes(q)
      || (x.sellerName || '').toLowerCase().includes(q));
  }, [campaigns, pickerQuery]);
  const images = c?.images.length ? c.images
    : c ? [productFallback(c.title)] : [];

  useEffect(() => {
    if (!link) { setQr(''); return; }
    QRCode.toDataURL(link, { width: 260, margin: 1 }).then(setQr).catch(() => setQr(''));
  }, [link]);
  useEffect(() => { setSlide(0); }, [c?.id]);
  useEffect(() => {
    if (images.length < 2) return;
    const t = window.setInterval(() => setSlide((s) => (s + 1) % images.length), 3400);
    return () => window.clearInterval(t);
  }, [images.length, c?.id]);
  useEffect(() => {
    if (!c) { setChat([]); return; }
    let live = true;
    apiGet(`/campaigns/${c.id}/comments`)
      .then((d) => { if (live) setChat((d.comments || []).slice(-3)); })
      .catch(() => { if (live) setChat([]); });
    return () => { live = false; };
  }, [c?.id]);

  useEffect(() => {
    if (!pickerOpen) return;
    pickerSearchRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [pickerOpen]);

  if (!c) return <section className="section narrow dash-page"><PageHead eyebrow="Live stream card" title="Show it live" /><BackendRequired /></section>;

  const pct = c.softUnits ? Math.min(100, (c.units / c.softUnits) * 100) : 0;
  const reached = c.units >= c.softUnits && c.softUnits > 0;
  const copyText = async (text: string, done: string) => {
    try { await navigator.clipboard.writeText(text); say(done); }
    catch { say(`Copy this link: ${text}`); }
  };
  const pickCampaign = (id: number) => {
    setSelectedId(id);
    setPickerOpen(false);
    setPickerQuery('');
    // Keep the address bar shareable for OBS without firing the hash
    // router, which would scroll the operator back to the top.
    window.history.replaceState(null, '', `#/overlay?id=${id}`);
  };

  return (
    <section className="section dash-page stream-page">
      <PageHead eyebrow="Live stream card" title="Show it live"
        sub="One card for your stream. Viewers scan, join, and watch the courier ride to the minimum." />

      {campaigns.length > 1 && (
        <div className="stream-picker" ref={pickerRef}>
          <span className="stream-picker-label" id="stream-picker-label">Campaign on stream</span>
          <button type="button" className="stream-picker-button" aria-haspopup="listbox"
            aria-expanded={pickerOpen} aria-labelledby="stream-picker-label"
            onClick={() => { setPickerOpen(!pickerOpen); setPickerIndex(Math.max(0, pickerShown.findIndex((x) => x.id === c.id))); }}>
            <img src={c.images[0] || productFallback(c.title)} alt="" aria-hidden="true" />
            <span className="stream-picker-current">
              <strong>{c.title}</strong>
              <small>{c.units}/{c.softUnits} units · {campaigns.length} campaigns</small>
            </span>
            <span className="stream-picker-chevron" aria-hidden="true">{pickerOpen ? '▴' : '▾'}</span>
          </button>
          {pickerOpen && (
            <div className="stream-picker-panel">
              <input ref={pickerSearchRef} type="search" value={pickerQuery}
                aria-label="Search campaigns" placeholder="Search by product or creator"
                onChange={(e) => { setPickerQuery(e.target.value); setPickerIndex(0); }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setPickerOpen(false);
                  if (e.key === 'ArrowDown') { e.preventDefault(); setPickerIndex((i) => Math.min(pickerShown.length - 1, i + 1)); }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setPickerIndex((i) => Math.max(0, i - 1)); }
                  if (e.key === 'Enter' && pickerShown[pickerIndex]) pickCampaign(pickerShown[pickerIndex].id);
                }} />
              <div className="stream-picker-list" role="listbox" aria-label="Campaigns">
                {pickerShown.length ? pickerShown.map((x, i) => (
                  <button key={x.id} type="button" role="option" aria-selected={x.id === c.id}
                    className={`${x.id === c.id ? 'active' : ''} ${i === pickerIndex ? 'highlighted' : ''}`}
                    onMouseEnter={() => setPickerIndex(i)} onClick={() => pickCampaign(x.id)}>
                    <img src={x.images[0] || productFallback(x.title)} alt="" aria-hidden="true" />
                    <span className="stream-picker-option">
                      <strong>{x.title}</strong>
                      <small>{x.sellerName || 'Creator'} · {x.units}/{x.softUnits} units · {x.phase}</small>
                    </span>
                    {x.id === c.id && <span className="stream-picker-check" aria-hidden="true">✓</span>}
                  </button>
                )) : (
                  <p className="stream-picker-empty">No campaign matches “{pickerQuery.trim()}”.
                    <button type="button" onClick={() => setPickerQuery('')}>Clear search</button></p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <div className={`stream-stage backdrop-${backdrop}`} aria-label="Stream preview">
        <span className="stream-watermark" aria-hidden="true">VAVIA</span>
        <span className="stream-live"><i aria-hidden="true" />LIVE</span>
        <span className="stream-days">{c.deadlineDays}d left</span>

        {showChat && (
          <div className="stream-chat" aria-label="Latest campaign comments">
            {chat.length ? chat.map((m) => (
              <p key={m.id} className={m.is_creator ? 'from-creator' : ''}>
                <Avatar name={m.author_name} color={m.author_avatar_color} image={m.author_avatar_image} className="stream-chat-pp" />
                <span><strong>{m.author_name}{m.is_creator ? ' · Creator' : ''}</strong>{m.body}</span>
              </p>
            )) : (
              <p className="chat-empty"><span><strong>Chat</strong>Comments from the campaign page land here.</span></p>
            )}
          </div>
        )}

        <div className="stream-card">
          <span className="stream-thumb" aria-hidden="true">
            {images.length
              ? images.map((src, i) => <img key={i} src={src} alt="" className={i === slide % images.length ? 'active' : ''} />)
              : <img src={productFallback(c.title)} alt="" className="active" />}
            {images.length > 1 && <span className="stream-dots">{images.map((_, i) => <i key={i} className={i === slide % images.length ? 'active' : ''} />)}</span>}
          </span>

          <div className="stream-main">
            <p className="stream-kicker">Vavia preorder{` · by ${c.sellerName || c.sellerIdentities[0]?.displayName || 'creator'}`}</p>
            <h3>{c.title}</h3>
            <div className="stream-stats">
              <span><strong>{fmt(c.raised)}</strong> XLM locked</span>
              <span><strong>{c.units}/{c.softUnits}</strong> units</span>
              <span><strong>{c.buyers}</strong> buyers</span>
              <span className={reached ? 'is-safe' : 'is-open'}>{reached ? 'Minimum reached' : `${Math.round(pct)}% to minimum`}</span>
            </div>
            <CourierLoader pct={pct}
              label={reached ? 'Minimum reached. The batch is real.'
                : `${Math.max(0, c.softUnits - c.units)} more units to the minimum. Miss it, claim back product money plus shipping locked.`} />
          </div>

          <div className="stream-qr">
            {qr ? <img src={qr} alt={`QR code linking to ${c.title}`} /> : <span className="stream-qr-wait">QR</span>}
            <strong>Scan to join</strong>
            <small>Money locked until the batch is real</small>
          </div>
        </div>
      </div>

      <div className="stream-controls panel">
        <span className="box-tab">Stage</span>
        <div className="stream-control-row">
          <div className="segmented" role="group" aria-label="Preview background">
            {([['studio', 'Studio'], ['midnight', 'Midnight'], ['transparent', 'Transparent']] as [Backdrop, string][]).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={backdrop === value}
                className={backdrop === value ? 'active' : ''} onClick={() => setBackdrop(value)}>{label}</button>
            ))}
          </div>
          <button type="button" className={`chat-toggle ${showChat ? 'active' : ''}`}
            aria-pressed={showChat} onClick={() => setShowChat(!showChat)}>
            <i aria-hidden="true" />Chat bubbles
          </button>
          <button className="btn btn-primary btn-small" onClick={() => void copyText(overlayLink, 'Overlay link copied. Paste it into OBS as a Browser Source.')}>Copy overlay link for OBS</button>
          <button className="btn btn-small" onClick={() => void copyText(link, 'Campaign link copied.')}>Copy campaign link</button>
        </div>
        <p className="stream-link" title={overlayLink}>Overlay: {overlayLink}</p>
      </div>

      <div className="stream-steps">
        <article><span className="box-tab">1 · Pick</span><p>Search and pick the campaign above. The card, QR, and chat follow it.</p></article>
        <article><span className="box-tab">2 · Show</span><p>Copy the overlay link into OBS as a Browser Source. Transparent fits OBS scenes, and you can drag its corners to resize it.</p></article>
        <article><span className="box-tab">3 · Watch</span><p>Every join moves the courier. Miss the minimum, buyers claim back product money plus shipping locked.</p></article>
      </div>
      <Note>No private order data on the stream card. Comments shown are already public on the campaign page.</Note>
    </section>
  );
}
