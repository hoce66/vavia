import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { BackendRequired, Mascot, Note, PageHead, Progress } from '../components/ui';
import { fmt, useStore } from '../lib/state';
export default function Overlay() {
  const { campaigns, c: featured } = useStore();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const c = campaigns.find((x) => x.id === selectedId) || featured;
  const [qr, setQr] = useState('');
  const [transparent, setTransparent] = useState(false);
  useEffect(() => { QRCode.toDataURL(window.location.href.split('#')[0] + '#/campaign', { width: 220, margin: 1 }).then(setQr).catch(() => setQr('')); }, []);
  if (!c) return <section className="section narrow dash-page"><PageHead eyebrow="Overlay" title="Show it live" /><BackendRequired /></section>;
  return (
    <section className="section narrow dash-page">
      <PageHead eyebrow="Overlay" title="Show it live" sub="Pick a campaign, copy the preview into your stream." />
      {campaigns.length > 1 && <div className="toolbar"><select aria-label="Overlay campaign" value={c.id} onChange={(e) => setSelectedId(Number(e.target.value))}>{campaigns.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></div>}
      <div className={`overlay-card ${transparent ? 'transparent' : ''}`}>
        <Mascot className="mini" />
        <div><p className="eyebrow">Vavia overlay</p><h3>{c.title}</h3>
        <p>{fmt(c.raised)} XLM, {c.units} units, {c.buyers} buyers</p>
        <Progress campaign={c} /><p className="muted">Miss the minimum, claim 100% of principal back.</p></div>
        {qr && <img src={qr} alt="QR code to the campaign" className="qr" />}
      </div>
      <div className="btn-row"><button className="btn" onClick={() => setTransparent(!transparent)}>{transparent ? 'Studio background' : 'Transparent background'}</button></div>
      <Note>No private order data on the overlay.</Note>
    </section>
  );
}
