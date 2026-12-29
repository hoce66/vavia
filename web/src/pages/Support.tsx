import { useEffect, useState } from 'react';
import { AuthPanel, BackendRequired, Note, PageHead } from '../components/ui';
import { apiGet, apiPost } from '../lib/api';
import { useStore } from '../lib/state';

const roles = [
  ['Buyer', 'Own orders, encrypted address survey, private tracking, refund and confirm.'],
  ['Seller', 'Campaign terms, fulfillment, decrypts buyer survey in seller browser only.'],
  ['Supplier', 'Production payout. No buyer address or tracking access.'],
  ['Arbiter', 'Dispute evidence without survey plaintext, splits only what stays locked.'],
  ['Owner', 'Public aggregates, read-only. No address, phone, survey, pickup, or tracking.'],
  ['Support', 'Tickets and order status. Cannot read encrypted surveys.'],
  ['Agent', 'Public data and prepare-only actions by default. No private rows.'],
] as const;

export default function Support() {
  const { backendToken, backendStatus, say } = useStore();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [busy, setBusy] = useState(false);
  const load = async () => { if (backendToken) setTickets((await apiGet('/tickets', backendToken)).tickets || []); };
  useEffect(() => { load().catch(() => undefined); }, [backendToken]);
  return (
    <section className="section dash-page">
      <PageHead eyebrow="Support" title="Need a hand?" sub="Message support. Funds and addresses stay untouched." />
      {backendStatus !== 'ready' || !backendToken ? <BackendRequired title="Connect to message support" /> : (
      <div className="split">
        <form className="panel" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try {
            await apiPost('/tickets', backendToken, { subject, message });
            setSubject(''); setMessage(''); await load();
            say('Message sent. Support will reply here.');
          } catch (err) { say(err instanceof Error ? err.message : 'Could not save ticket.'); }
          finally { setBusy(false); }
        }}>
          <h3>Open a ticket</h3>
          <div className="form-grid">
            <label className="wide">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} required placeholder="My order has not shipped" /></label>
            <label className="wide">Message<textarea value={message} onChange={(e) => setMessage(e.target.value)} required placeholder="Campaign, order, and what happened. Do not paste your home address." /></label>
          </div>
          <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Saving...' : 'Send to support'}</button>
          <Note>Do not paste your home address. Surveys stay encrypted for the seller.</Note>
          {tickets.length > 0 && <><h3>Your tickets</h3>{tickets.map((t) => <div className="row" key={String(t.id)}><span>{String(t.subject)}</span><strong>{String(t.status)}</strong></div>)}</>}
        </form>
        <div className="panel">
          <h3>Identity</h3>
          <AuthPanel compact />
          <h3>Who can see what</h3>
          {roles.map(([r, d]) => <div className="row" key={r}><span>{r}</span><strong>{d}</strong></div>)}
        </div>
      </div>)}
    </section>
  );
}
