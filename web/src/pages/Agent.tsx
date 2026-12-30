import { go, PageHead } from '../components/ui';

const cards: Array<[string, string, string, string]> = [
  ['Check a campaign', 'See how close a preorder is to its goal, when it ends, and what stage it is in.', '/campaign', 'See campaigns'],
  ['Prepare a preorder', 'Set up a new preorder step by step, then review everything before you publish it.', '/create', 'Start a preorder'],
  ['Track delivery and refunds', 'Follow the orders you backed, from payment to delivery, or to a full refund if the goal is missed.', '/buyer', 'My orders'],
  ['Export order totals', 'For sellers: see how many of each option sold, without any buyer names or addresses.', '/seller', 'Open Selling'],
];

export default function Agent() {
  return (<section className="section dash-page">
    <PageHead eyebrow="Assistant" title="Assistant helps you prepare. You always sign." sub="Pick what you want to do. Nothing moves until you approve it in your own wallet." />
    <div className="split">
      {cards.map(([title, text, route, label]) => (
        <div className="panel" key={title}>
          <h3>{title}</h3>
          <p>{text}</p>
          <div className="btn-row" style={{ marginTop: 'auto' }}>
            <button className="btn btn-primary" onClick={() => go(route)}>{label}</button>
          </div>
        </div>
      ))}
    </div>
    <div className="panel" style={{ marginTop: 14 }}>
      <h3>Your money stays yours</h3>
      <p>The assistant never holds your private key, cannot move your funds, and cannot read buyer addresses. It only helps you get ready. Every payment, release, and refund needs your own signature in your wallet.</p>
    </div>
  </section>);
}
