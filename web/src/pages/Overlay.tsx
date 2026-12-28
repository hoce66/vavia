import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Mascot, Progress } from '../components/ui';
import { fmt, useStore } from '../lib/state';
export default function Overlay() {
  const { c } = useStore();
  const [qr, setQr] = useState('');
  const [transparent, setTransparent] = useState(false);
  useEffect(() => { QRCode.toDataURL(window.location.href.split('#')[0] + '#/campaign', { width: 220, margin: 1 }).then(setQr).catch(() => setQr('')); }, []);
  return (<section className="section narrow">
    <p className="eyebrow">Overlay</p><h1 className="page-title">For streams and community screens.</h1>
    <div className={`overlay-card ${transparent ? 'transparent' : ''}`}>
      <Mascot className="mini" />
      <div><p className="eyebrow">Vavia overlay · demo</p><h3>{c.title}</h3>
      <p>{fmt(c.raised)} XLM · {c.units} units · {Math.round((c.raised / c.softFunds) * 100)}% of soft cap</p>
      <Progress /><p className="muted">Miss the soft cap, claim 100% of principal back.</p></div>
      {qr && <img src={qr} alt="QR code to the demo campaign" className="qr" />}
    </div>
    <div className="btn-row"><button className="btn" onClick={() => setTransparent(!transparent)}>{transparent ? 'Studio background' : 'Transparent background'}</button></div>
    <p className="muted">No private order data on the overlay. QR opens the campaign link.</p>
  </section>);
}
