import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { BackendRequired, CourierLoader, Note, PageHead } from '../components/ui';
import { hoodie } from '../assets/images';
import { fmt, useStore } from '../lib/state';

export default function Overlay() {
  const { campaigns, c: featured, say } = useStore();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const c = campaigns.find((x) => x.id === selectedId) || featured;
  const [qr, setQr] = useState('');
  const [transparent, setTransparent] = useState(false);
  const link = c ? `${window.location.href.split('#')[0]}#/campaign?id=${c.id}` : '';
  useEffect(() => {
    if (!link) { setQr(''); return; }
    QRCode.toDataURL(link, { width: 220, margin: 1 }).then(setQr).catch(() => setQr(''));
  }, [link]);
  if (!c) return <section className="section narrow dash-page"><PageHead eyebrow="Live stream card" title="Show it live" /><BackendRequired /></section>;
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(link); say('Campaign link copied.'); }
    catch { say(`Copy this link: ${link}`); }
  };
  return (
    <section className="section narrow dash-page">
      <PageHead eyebrow="Live stream card" title="Show it live" sub="Pick a campaign. Viewers scan the code or open the copied link." />
      {campaigns.length > 1 && <div className="toolbar"><select aria-label="Campaign for stream card" value={c.id} onChange={(e) => setSelectedId(Number(e.target.value))}>{campaigns.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></div>}
      <div className={`overlay-card ${transparent ? 'transparent' : ''}`}>
        <span className="overlay-thumb" aria-hidden="true">
          {c.images[0] ? <img src={c.images[0]} alt="" />
            : /hoodie|shirt|tee|jacket/i.test(c.title) ? <img src={hoodie} alt="" />
            : <span className="show-initial">{c.title.replace(/^The /, '').charAt(0)}</span>}
        </span>
        <div className="overlay-main"><p className="eyebrow">Vavia preorder</p><h3>{c.title}</h3>
        <p>{fmt(c.raised)} XLM locked, {c.units}/{c.softUnits} units, {c.buyers} buyers</p>
        <CourierLoader pct={c.softUnits ? (c.units / c.softUnits) * 100 : 0}
          label={c.units >= c.softUnits ? 'Minimum reached. The batch is real.' : `${Math.max(0, c.softUnits - c.units)} more units to the minimum. Miss it, claim 100% back.`} /></div>
        {qr && <img src={qr} alt={`QR code linking to ${c.title}`} className="qr" />}
      </div>
      <div className="btn-row">
        <button className="btn btn-primary" onClick={copyLink}>Copy campaign link</button>
        <button className="btn" onClick={() => setTransparent(!transparent)}>{transparent ? 'Studio background' : 'Transparent background'}</button>
      </div>
      <p className="receipt">{link}</p>
      <Note>No private order data on the stream card.</Note>
    </section>
  );
}
