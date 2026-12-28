import { useEffect, useState } from 'react';
import { apiConfigured, apiHealth } from '../lib/api';
import { useStore } from '../lib/state';

const roles = [
  ['Buyer', 'Own orders, encrypted address survey, private tracking, refund and confirm.'],
  ['Seller', 'Campaign terms, fulfillment orders, production updates, shipment.'],
  ['Supplier', 'Production payout and the orders they must make.'],
  ['Arbiter', 'Dispute evidence for assigned campaigns, splits only what stays locked.'],
  ['Owner', 'Public aggregates, read-only. No address, phone, survey, or tracking rows.'],
  ['Support', 'Tickets and order status. Survey access needs logged buyer consent.'],
  ['Agent', 'Public data and prepare-only actions by default. No private rows.'],
];

export default function Support() {
  const { say } = useStore();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [apiOk, setApiOk] = useState(false);
  useEffect(() => { apiHealth().then(setApiOk); }, []);
  return (
    <section className="section">
      <p className="eyebrow">Support</p>
      <h1 className="page-title">Help, without touching funds.</h1>
      <p className="muted">Support can read order status and reply to tickets. Support cannot release, refund, or redirect money. Those rules live in the Stellar contract.</p>
      <div className="split">
        <div className="panel">
          <h3>Open a ticket (demo)</h3>
          <div className="form-grid">
            <label className="wide">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="My order has not shipped" /></label>
            <label className="wide">Message<textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Campaign, order, and what happened" /></label>
          </div>
          <button className="btn btn-primary" onClick={() => say(subject ? 'Ticket saved in this demo tab. Nothing was sent.' : 'Add a subject first.')}>Save ticket</button>
          <p className="muted small">{apiConfigured ? (apiOk ? 'Backend API connected. Tickets store in the off-chain database.' : 'Backend API configured but unreachable right now.') : 'No backend API configured on this static page, so tickets stay demo-only.'} Address surveys stay encrypted and are never attached by default. Address surveys stay encrypted and are never attached by default.</p>
        </div>
        <div className="panel">
          <h3>Who can see what</h3>
          {roles.map(([r, d]) => <div className="row" key={r}><span>{r}</span><strong>{d}</strong></div>)}
        </div>
      </div>
    </section>
  );
}
