import { Mascot, Note, PageHead, WalletButton, go, useWallet } from '../components/ui';
const steps = [
  ['Seller opens a preorder', 'Price, choices, minimum, maximum, deadline. Terms lock when the first buyer joins.'],
  ['Buyers chip in', 'Funds lock in the Soroban contract, not the seller account. Progress is public.'],
  ['Target missed', 'Every buyer claims back 100% of product money plus shipping locked. Vavia fee: zero. The Stellar network fee is not refunded.'],
  ['Target reached', 'Production share is released to the maker. Fee 2% comes from the seller side.'],
  ['Shipped and confirmed', 'Private tracking per buyer. Final release on confirmation or review expiry.'],
  ['Something wrong', 'A dispute freezes what is still locked. The named referee decides the rest.'],
];
export default function How() {
  const wallet = useWallet();
  return (<section className="section dash-page">
    <PageHead eyebrow="How it works" title="Locked until it ships" sub="Six steps, no surprises." />
    <div className="split">
      <div className="steps">{steps.map(([t, d], i) => (
        <div className="step" key={t}><span className="step-n">{i + 1}</span><div><h3>{t}</h3><p className="muted">{d}</p></div></div>
      ))}</div>
      <div className="panel center"><Mascot />
        <h3>Money locked by contract. Addresses stay private.</h3>
        <Note>Targets and money are public on Stellar. Names, addresses, and tracking stay private.</Note>
        {wallet
          ? <button className="btn btn-wallet" onClick={() => go('/campaign')}>Open dashboard</button>
          : <WalletButton />}
      </div>
    </div>
  </section>);
}
