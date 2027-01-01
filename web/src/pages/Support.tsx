import { useEffect, useState } from 'react';
import { AuthPanel, Note, PageHead } from '../components/ui';
import { apiGet, apiPost } from '../lib/api';
import Turnstile, { turnstileConfigured } from '../components/Turnstile';
import { useStore } from '../lib/state';

const roles = [
  ['Buyer', 'Own orders, encrypted address, private tracking, refund and confirm.'],
  ['Seller', 'Campaign terms and delivery. Reads buyer address only after decrypting in the seller browser.'],
  ['Supplier', 'Production payout. No buyer address or tracking access.'],
  ['Dispute referee', 'Dispute evidence without the private address. Splits only what stays locked.'],
  ['Owner', 'Public totals, read-only. No address, phone, pickup code, or tracking.'],
  ['Support', 'Tickets and order status. Cannot read encrypted addresses.'],
  ['Assistant', 'Public data and prepared actions. No private rows.'],
] as const;

type Ticket = { id: string; subject: string; status: string; created_at?: number };
type Message = { id: string; role: string; body: string; created_at?: number };

export default function Support() {
  const { backendToken, backendStatus, say } = useStore();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const connected = backendStatus === 'ready' && Boolean(backendToken);
  const load = async () => { if (backendToken) setTickets((await apiGet('/tickets', backendToken)).tickets || []); };
  const openTicket = async (id: string) => {
    setSelectedId(id); setMessages([]);
    try { setMessages((await apiGet(`/tickets/${id}/messages`, backendToken)).messages || []); }
    catch (err) { say(err instanceof Error ? err.message : 'Could not open that ticket.'); }
  };
  useEffect(() => {
    setTickets([]); setSelectedId(''); setMessages([]); setReply(''); setSubject(''); setMessage('');
    load().catch(() => undefined);
  }, [backendToken]);
  return (
    <section className="section dash-page">
      <PageHead eyebrow="Support" title="Need a hand?" sub="Preview help first. Connect only to send or read your tickets." />
      {!connected && (
        <div className="panel connect-preview">
          <h3>Preview before you connect</h3>
          <p className="muted">You can read what support can and cannot see below. Connect in the Identity panel to send a ticket, so replies stay private to you.</p>
        </div>
      )}
      <div className="split">
        <div className="panel">
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (!connected) { say('Connect Varial first. Your message stays on this page.'); return; }
            if (turnstileConfigured && !turnstileToken) { say('Finish the anti-bot check first.'); return; }
            setBusy(true);
            try {
              const r = await apiPost('/tickets', backendToken, { subject, message, turnstile_token: turnstileToken });
              setSubject(''); setMessage(''); await load();
              say('Message sent. Support will reply here.');
              if (r.ticket_id) await openTicket(r.ticket_id);
            } catch (err) { say(err instanceof Error ? err.message : 'Could not save ticket.'); }
            finally { setBusy(false); setTurnstileReset((x) => x + 1); }
          }}>
            <h3>Open a ticket</h3>
            <div className="form-grid">
              <label className="wide">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} required placeholder="My order has not shipped" /></label>
              <label className="wide">Message<textarea value={message} onChange={(e) => setMessage(e.target.value)} required placeholder="Campaign, order, and what happened. Do not paste your home address." /></label>
            </div>
            <button className="btn btn-primary" type="submit" disabled={busy || !connected || (turnstileConfigured && !turnstileToken)}>{busy ? 'Saving...' : 'Send to support'}</button>
            <Turnstile action="support" onToken={setTurnstileToken} resetKey={turnstileReset} />
            <Note>Do not paste your home address. Addresses stay encrypted for the seller.</Note>
          </form>
          <h3>Your tickets</h3>
          {!connected ? <p className="muted">Your private tickets appear here after you connect.</p>
            : tickets.length ? (
              <div className="ticket-list">{tickets.map((t) => (
                <button type="button" key={t.id} className={`ticket-row ${selectedId === t.id ? 'selected' : ''}`} onClick={() => openTicket(t.id)}>
                  <span>{t.subject}</span><strong>{t.status}</strong>
                </button>
              ))}</div>
            ) : <p className="muted">No tickets yet.</p>}
          {selectedId && (
            <div className="ticket-thread">
              <h3>Conversation</h3>
              {messages.length ? messages.map((m) => (
                <article key={m.id} className={`ticket-message ${m.role === 'support' ? 'from-support' : ''}`}>
                  <strong>{m.role === 'support' ? 'Support' : 'You'}</strong>
                  <p>{m.body}</p>
                </article>
              )) : <p className="muted">Loading messages...</p>}
              <form onSubmit={async (e) => {
                e.preventDefault();
                if (turnstileConfigured && !turnstileToken) { say('Finish the anti-bot check above first.'); return; }
                setBusy(true);
                try {
                  await apiPost('/tickets/reply', backendToken, { ticket_id: selectedId, message: reply, turnstile_token: turnstileToken });
                  setReply(''); await openTicket(selectedId); await load();
                  say('Reply sent.');
                } catch (err) { say(err instanceof Error ? err.message : 'Could not send reply.'); }
                finally { setBusy(false); setTurnstileReset((x) => x + 1); }
              }}>
                <label>Reply<textarea value={reply} onChange={(e) => setReply(e.target.value)} required placeholder="Write your reply" /></label>
                <button className="btn btn-primary" type="submit" disabled={busy || !reply.trim() || (turnstileConfigured && !turnstileToken)}>{busy ? 'Sending...' : 'Send reply'}</button>
              </form>
            </div>
          )}
        </div>
        <div className="panel">
          <h3>Identity</h3>
          <AuthPanel compact />
          <h3>Who can see what</h3>
          {roles.map(([r, d]) => <div className="row" key={r}><span>{r}</span><strong>{d}</strong></div>)}
        </div>
      </div>
    </section>
  );
}
