import { Mascot, go } from '../components/ui';
const steps = [
  ['Seller opens a preorder', 'Price, variants, soft cap, hard cap, deadline. Terms lock at the first contribution.'],
  ['Buyers chip in', 'Funds lock in the Soroban contract, not the seller account. Progress is public.'],
  ['Target missed', 'Every buyer claims back 100% of principal. Vavia fee: zero.'],
  ['Target reached', 'Production share releases to the supplier. Fee 2.5% comes from the seller side.'],
  ['Shipped and confirmed', 'Private tracking per buyer. Final release on confirmation or review expiry.'],
  ['Something wrong', 'A dispute freezes what is still locked. The named arbiter splits the remainder.'],
];
export default function How() {
  return (<section className="section">
    <p className="eyebrow">How it works</p><h1 className="page-title">Locked until it ships.</h1>
    <div className="split">
      <div className="steps">{steps.map(([t, d], i) => (
        <div className="step" key={t}><span className="step-n">{i + 1}</span><div><h3>{t}</h3><p className="muted">{d}</p></div></div>
      ))}</div>
      <div className="panel center"><Mascot />
        <h3>Money on-chain. Addresses off-chain.</h3>
        <p className="muted">Targets, fees, releases, and refunds are public on Stellar. Names, addresses, phone numbers, and tracking stay private.</p>
        <button className="btn btn-primary" onClick={() => go('/campaign')}>See a campaign</button>
      </div>
    </div>
  </section>);
}
