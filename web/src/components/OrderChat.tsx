import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from '../lib/api';
import { useStore } from '../lib/state';

type ChatMessage = {
  id: string; body: string; mine: boolean; senderLabel: string; createdAt: number;
};

const MAX_LEN = 500;

// Order chat between one buyer and the creator. The server filters
// links, seed phrases, and off-platform payment talk, and rate limits
// sending; its refusal message is shown as-is so people learn the
// rule instead of guessing.
export default function OrderChat({ orderId, role, otherLabel }: {
  orderId: string; role: 'buyer' | 'seller'; otherLabel: string;
}) {
  const { backendToken, say } = useStore();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [reportingId, setReportingId] = useState('');
  const [reportReason, setReportReason] = useState('');
  const [confirmBlock, setConfirmBlock] = useState(false);

  const load = useCallback(async () => {
    if (!orderId || !backendToken) return;
    try {
      const r = await apiGet(`/orders/messages?order_id=${encodeURIComponent(orderId)}`, backendToken);
      const rows = Array.isArray(r.messages) ? r.messages : [];
      setMessages(rows.map((m: Record<string, unknown>) => {
        const senderRole = String(m.sender_role || m.role || '').toLowerCase();
        const mine = typeof m.mine === 'boolean' ? m.mine
          : typeof m.is_mine === 'boolean' ? m.is_mine
            : senderRole ? senderRole === role : false;
        return {
          id: String(m.id ?? m.message_id ?? ''),
          body: String(m.body ?? m.text ?? m.message ?? ''),
          mine,
          senderLabel: mine ? 'You' : String(m.sender_name || otherLabel),
          createdAt: Number(m.created_at || 0),
        };
      }).filter((m: ChatMessage) => m.body));
      setBlocked(Boolean(r.blocked ?? r.is_blocked));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chat could not load.');
    } finally { setLoaded(true); }
  }, [orderId, backendToken, role, otherLabel]);

  useEffect(() => { setLoaded(false); setMessages([]); setDraft(''); setError(''); setBlocked(false); setReportingId(''); setReportReason(''); setConfirmBlock(false); void load(); }, [load]);

  const send = async () => {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy('send'); setError('');
    try {
      await apiPost('/orders/messages', backendToken, { order_id: orderId, body });
      setDraft('');
      await load();
    } catch (e) {
      // Rate limit and content filter refusals come from the server.
      setError(e instanceof Error ? e.message : 'Message was not sent.');
    } finally { setBusy(''); }
  };

  const report = async (messageId: string) => {
    setBusy('report'); setError('');
    try {
      await apiPost('/orders/messages/report', backendToken, {
        order_id: orderId, message_id: messageId, reason: reportReason.trim() || undefined,
      });
      setReportingId(''); setReportReason('');
      say('Message reported. Support can review this order chat.', 'success');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Report was not sent.');
    } finally { setBusy(''); }
  };

  const block = async () => {
    setBusy('block'); setError('');
    try {
      const r = await apiPost('/orders/messages/block', backendToken, { order_id: orderId, blocked: !blocked });
      setBlocked(typeof r?.blocked === 'boolean' ? r.blocked : !blocked);
      setConfirmBlock(false);
      say(blocked ? 'Chat unblocked for this order.' : 'Blocked. This person can no longer message you about this order.', 'success');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Block did not save.');
    } finally { setBusy(''); }
  };

  return (
    <div className="order-chat">
      <div className="order-chat-head">
        <h3>Order chat</h3>
        {blocked
          ? <button type="button" className="btn btn-small" disabled={busy === 'block'} onClick={() => void block()}>Unblock</button>
          : confirmBlock
            ? <span className="order-chat-confirm">
                <span>Block {otherLabel} on this order?</span>
                <button type="button" className="btn btn-small" disabled={busy === 'block'} onClick={() => void block()}>Yes, block</button>
                <button type="button" className="btn btn-small" onClick={() => setConfirmBlock(false)}>Back</button>
              </span>
            : <button type="button" className="btn btn-small" onClick={() => setConfirmBlock(true)}>Block</button>}
      </div>
      <p className="order-chat-rules">
        Keep it about this order. No links, no seed phrases or OTP codes, and never pay outside Vavia.
        Anyone asking for those is not Vavia support.
      </p>
      {error && <div className="lock-error" role="alert"><strong>Chat</strong><span>{error}</span></div>}
      <div className="order-chat-list" aria-live="polite">
        {messages.length ? messages.map((m) => (
          <div key={m.id || `${m.createdAt}-${m.body}`} className={`order-chat-msg ${m.mine ? 'mine' : ''}`}>
            <small>{m.senderLabel}{m.createdAt ? `, ${new Date(m.createdAt * (m.createdAt < 10_000_000_000 ? 1000 : 1)).toLocaleString()}` : ''}</small>
            <p>{m.body}</p>
            {!m.mine && m.id && (reportingId === m.id ? (
              <span className="order-chat-report">
                <input value={reportReason} maxLength={200} placeholder="Reason, optional"
                  onChange={(e) => setReportReason(e.target.value)} aria-label="Report reason" />
                <button type="button" className="btn btn-small" disabled={busy === 'report'} onClick={() => void report(m.id)}>Send report</button>
                <button type="button" className="btn btn-small" onClick={() => setReportingId('')}>Back</button>
              </span>
            ) : (
              <button type="button" className="order-chat-report-btn" onClick={() => setReportingId(m.id)}>Report</button>
            ))}
          </div>
        )) : <p className="muted">{loaded ? 'No messages yet. Say hello about this order.' : 'Loading chat...'}</p>}
      </div>
      {blocked
        ? <p className="warn-box">You blocked this chat. Unblock above to message again.</p>
        : (
          <div className="order-chat-send">
            <textarea value={draft} maxLength={MAX_LEN} rows={2}
              placeholder={`Message ${otherLabel} about this order`}
              aria-label="Chat message"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
            <div className="order-chat-send-row">
              <small className="muted">{draft.length}/{MAX_LEN}. Slow down if asked, spam is rate limited.</small>
              <button type="button" className="btn btn-primary" disabled={!draft.trim() || busy === 'send'} onClick={() => void send()}>
                {busy === 'send' ? 'Sending...' : 'Send'}
              </button>
            </div>
          </div>
        )}
    </div>
  );
}
