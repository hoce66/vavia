import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { BackendRequired, Mascot, Progress } from '../components/ui';
import { fmt, useStore } from '../lib/state';
export default function Overlay() {
  const { c } = useStore();
  const [qr, setQr] = useState('');
  const [transparent, setTransparent] = useState(false);
  useEffect(() => { QRCode.toDataURL(window.location.href.split('#')[0] + '#/campaign', { width: 220, margin: 1 }).then(setQr).catch(() => setQr('')); }, []);
  if (!c) return <section className="section narrow"><p className="eyebrow">Overlay</p><h1 className="page-title">Backend campaign required.</h1><BackendRequired /></section>;
  return (
    <section className="section narrow">
      <p className="eyebrow">Overlay · backend database</p><h1 className="page-title">For streams and community screens.</h1>
      <div className={`overlay-card ${transparent ? 'transparent' : ''}`}>
        <Mascot className="mini" />
        <div><p className="eyebrow">Vavia overlay</p><h3>{c.title}</h3>
        <p>{fmt(c.raised)} XLM · {c.units} units · {c.buyers} buyers</p>
        <Progress /><p className="muted">Miss the minimum, claim 100% of principal back.</p></div>
        {qr && <img src={qr} alt="QR code to the campaign" className="qr" />}
      </div>
      <div className="btn-row"><button className="btn" onClick={() => setTransparent(!transparent)}>{transparent ? 'Studio background' : 'Transparent background'}</button></div>
      <p className="muted">No private order data on the overlay.</p>
    </section>
  );
}
