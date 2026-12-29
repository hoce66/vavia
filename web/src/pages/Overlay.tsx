import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { BackendRequired, CourierLoader, Note, PageHead } from '../components/ui';
import { hoodie } from '../assets/images';
import { apiGet } from '../lib/api';
import { fmt, useStore } from '../lib/state';

type Backdrop = 'studio' | 'midnight' | 'transparent';
type ChatLine = { id: string; body: string; author_name: string; author_avatar_color?: string; is_creator: boolean };

export default function Overlay() {
  const { campaigns, c: featured, say } = useStore();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const c = campaigns.find((x) => x.id === selectedId) || featured;
  const [qr, setQr] = useState('');
  const [backdrop, setBackdrop] = useState<Backdrop>('studio');
  const [showChat, setShowChat] = useState(true);
  const [slide, setSlide] = useState(0);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const link = c ? `${window.location.href.split('#')[0]}#/campaign?id=${c.id}` : '';
  const images = c?.images.length ? c.images
    : c && /hoodie|shirt|tee|jacket/i.test(c.title) ? [hoodie] : [];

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

  if (!c) return <section className="section narrow dash-page"><PageHead eyebrow="Live stream card" title="Show it live" /><BackendRequired /></section>;

  const pct = c.softUnits ? Math.min(100, (c.units / c.softUnits) * 100) : 0;
  const reached = c.units >= c.softUnits && c.softUnits > 0;
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(link); say('Campaign link copied.'); }
    catch { say(`Copy this link: ${link}`); }
  };

  return (
    <section className="section dash-page stream-page">
      <PageHead eyebrow="Live stream card" title="Show it live"
        sub="One card for your stream. Viewers scan, join, and watch the courier ride to the minimum." />

      {campaigns.length > 1 && (
        <div className="stream-picker" role="tablist" aria-label="Campaign for stream card">
          {campaigns.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={x.id === c.id}
              className={x.id === c.id ? 'active' : ''} onClick={() => setSelectedId(x.id)}>
              {x.images[0] || /hoodie|shirt|tee|jacket/i.test(x.title)
                ? <img src={x.images[0] || hoodie} alt="" aria-hidden="true" />
                : <i aria-hidden="true">{x.title.replace(/^The /, '').charAt(0)}</i>}
              <span>{x.title}</span>
            </button>
          ))}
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
                <b style={{ background: m.author_avatar_color || '#f04e23' }} aria-hidden="true">
                  {m.author_name.replace(/^@/, '').charAt(0).toUpperCase()}</b>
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
              : <span className="show-initial">{c.title.replace(/^The /, '').charAt(0)}</span>}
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
                : `${Math.max(0, c.softUnits - c.units)} more units to the minimum. Miss it, claim 100% back.`} />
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
          <button className="btn btn-primary btn-small" onClick={copyLink}>Copy campaign link</button>
        </div>
        <p className="stream-link" title={link}>{link}</p>
      </div>

      <div className="stream-steps">
        <article><span className="box-tab">1 · Pick</span><p>Choose the campaign above. The card, QR, and chat follow it.</p></article>
        <article><span className="box-tab">2 · Show</span><p>Put this page or the copied link on stream. Transparent fits OBS scenes.</p></article>
        <article><span className="box-tab">3 · Watch</span><p>Every join moves the courier. Miss the minimum, buyers claim 100% back.</p></article>
      </div>
      <Note>No private order data on the stream card. Comments shown are already public on the campaign page.</Note>
    </section>
  );
}
