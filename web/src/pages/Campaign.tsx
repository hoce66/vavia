import { useEffect, useMemo, useState } from 'react';
import { Avatar, BackButton, BackendRequired, CampaignCard, CampaignGallery, CreatorIdentity, Guard, LivePanel, Note, PageHead, Progress, WalletButton, go, useWallet } from '../components/ui';
import { fmt, useStore, type Campaign as CampaignType } from '../lib/state';
import { apiGet, apiPost } from '../lib/api';
import Turnstile, { turnstileConfigured } from '../components/Turnstile';

function campaignIdFromHash() {
  const query = window.location.hash.split('?')[1] || '';
  const id = Number(new URLSearchParams(query).get('id'));
  return Number.isInteger(id) && id > 0 ? id : null;
}

type Comment = { id: string; parent_id: string | null; body: string; created_at: string;
  author_wallet: string; author_name: string; author_handle: string | null;
  author_provider: string | null; author_avatar_color?: string; author_avatar_image?: string; is_creator: boolean };

function CampaignComments({ campaignId }: { campaignId: number }) {
  const { backendToken, say } = useStore();
  const wallet = useWallet();
  const [comments, setComments] = useState<Comment[]>([]);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    apiGet(`/campaigns/${campaignId}/comments`)
      .then((d) => { if (live) setComments(d.comments || []); })
      .catch(() => { if (live) setComments([]); })
      .finally(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [campaignId]);
  const post = async (body: string, parentId: string | null) => {
    if (!wallet || !backendToken) { say('Connect Varial first to comment.'); return; }
    if (!body.trim()) return;
    if (turnstileConfigured && !turnstileToken) { say('Finish the anti-bot check first.'); return; }
    setBusy(true);
    try {
      const d = await apiPost(`/campaigns/${campaignId}/comments`, backendToken,
        { body: body.trim(), parent_id: parentId, turnstile_token: turnstileToken });
      setComments(d.comments || []);
      if (parentId) { setReplyDraft(''); setReplyTo(null); } else setDraft('');
      say(parentId ? 'Reply posted.' : 'Comment posted.');
    } catch (e) { say(e instanceof Error ? e.message : 'Comment could not be posted.'); }
    finally { setBusy(false); setTurnstileReset((x) => x + 1); }
  };
  const roots = comments.filter((x) => !x.parent_id);
  const replies = (id: string) => comments.filter((x) => x.parent_id === id);
  const item = (x: Comment, reply = false) => (
    <article key={x.id} className={`comment-item ${reply ? 'is-reply' : ''}`}>
      <Avatar name={x.author_name} color={x.author_avatar_color} image={x.author_avatar_image} className="comment-avatar" />
      <div className="comment-body">
        <p className="comment-meta"><strong>{x.author_name}</strong>
          {x.is_creator && <span className="comment-creator">Creator</span>}
          {x.author_handle && <span>{x.author_provider === 'x' ? 'X' : 'YouTube'} @{x.author_handle.replace(/^@/, '')}</span>}
          <time>{new Date(x.created_at).toLocaleDateString()}</time></p>
        <p>{x.body}</p>
        {!reply && <button type="button" className="comment-reply-btn"
          onClick={() => setReplyTo(replyTo === x.id ? null : x.id)}>
          {replyTo === x.id ? 'Cancel' : `Reply${replies(x.id).length ? ` (${replies(x.id).length})` : ''}`}</button>}
      </div>
    </article>
  );
  const thread = (x: Comment) => (
    <div key={x.id} className="comment-thread">
      {item(x)}
      {replies(x.id).map((r) => item(r, true))}
      {replyTo === x.id && (
        <form className="comment-form is-reply-form" onSubmit={(e) => { e.preventDefault(); void post(replyDraft, x.id); }}>
          <textarea aria-label={`Reply to ${x.author_name}`} maxLength={1000} rows={2}
            placeholder={`Reply to ${x.author_name}...`} value={replyDraft}
            onChange={(e) => setReplyDraft(e.target.value)} />
          <button className="btn btn-primary btn-small" disabled={busy || !replyDraft.trim() || (turnstileConfigured && !turnstileToken)}>Post reply</button>
        </form>)}
    </div>
  );
  return (
    <section className="panel comments-panel" id="campaign-comments" aria-label="Campaign comments">
      <div className="comments-head"><h3>Comments</h3><span>{comments.length}</span></div>
      <form className="comment-form" onSubmit={(e) => { e.preventDefault(); void post(draft, null); }}>
        <textarea aria-label="Write a comment" maxLength={1000} rows={2} disabled={!wallet || busy}
          placeholder={wallet ? 'Ask the creator or talk with other buyers...' : 'Connect Varial to join the conversation.'}
          value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button className="btn btn-primary btn-small" disabled={busy || !draft.trim() || !wallet || (turnstileConfigured && !turnstileToken)}>
          {wallet ? 'Post comment' : 'Connect in the join panel to comment'}</button>
      </form>
      <Turnstile action="comment" onToken={setTurnstileToken} resetKey={turnstileReset} />
      <div className="comment-list">
        {roots.length ? roots.map((x) => thread(x))
          : <p className="muted">{loaded ? 'No comments yet. Ask about sizing, delivery, or the batch.' : 'Loading comments...'}</p>}
      </div>
      <Note>Comments are public. Never post your address or phone number here.</Note>
    </section>
  );
}

export default function Campaign() {
  const { campaigns, backendStatus } = useStore();
  const wallet = useWallet();
  const [selectedId, setSelectedId] = useState<number | null>(() => campaignIdFromHash());
  const [query, setQuery] = useState('');
  // Cart: quantity per variant, so one order can mix sizes and
  // colors. Flat shipping is charged once for the whole cart.
  const [cart, setCart] = useState<Record<number, number>>({});
  const selected: CampaignType | null = campaigns.find((x) => x.id === selectedId) || null;
  const shown = useMemo(() => campaigns.filter((x) => x.title.toLowerCase().includes(query.trim().toLowerCase())), [campaigns, query]);

  useEffect(() => {
    const onHash = () => setSelectedId(campaignIdFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => { setCart({}); }, [selectedId]);

  const open = (id: number) => { window.location.hash = `/campaign?id=${id}`; };
  const back = () => { window.location.hash = wallet ? '/campaign' : '/'; };
  // The hash is the router here, so a plain "#campaign-comments" anchor
  // would replace the campaign route and land on the homepage. Scroll
  // to the comments panel directly and leave the route untouched.
  const scrollToComments = () => {
    const panel = document.getElementById('campaign-comments');
    if (!panel) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  // A shared campaign link stays public. The campaign list is the
  // dashboard showcase, so it opens only after connecting. Vavia is
  // not a marketplace to browse before entering.
  if (!selected && selectedId !== null) {
    return (
      <section className="section dash-page">
        <BackButton label={wallet ? 'All campaigns' : 'Back to homepage'} onClick={() => go(wallet ? '/campaign' : '/')} />
        {backendStatus === 'ready'
          ? <div className="panel empty-state"><h3>Campaign not found</h3>
              <p className="muted">This link does not match a campaign. Check the link with the creator who shared it.</p></div>
          : <BackendRequired title="Campaign is loading" />}
      </section>
    );
  }
  if (!selected) {
    if (!wallet) {
      return (
        <Guard title="Your dashboard" hint="Campaigns, orders, and selling live inside. Connect your wallet to enter.">
          <span />
        </Guard>
      );
    }
    const searching = query.trim().length > 0;
    return (
      <section className="section dash-page">
        <PageHead eyebrow="Campaigns" title="Preorders open now" sub="Pick one to see the creator, target, price, and join form." />
        {campaigns.length > 1 && (
          <div className="toolbar">
            <input type="search" aria-label="Search campaigns" placeholder="Search campaigns" value={query} onChange={(e) => setQuery(e.target.value)} />
            {searching && <>
              <span className="toolbar-count" aria-live="polite">{shown.length} of {campaigns.length}</span>
              <button type="button" className="toolbar-clear" onClick={() => setQuery('')}>Clear</button>
            </>}
          </div>
        )}
        {shown.length ? (
          <div className="show-grid">{shown.map((x) => <CampaignCard key={x.id} campaign={x} onOpen={() => open(x.id)} />)}</div>
        ) : backendStatus === 'ready' && searching ? (
          <div className="panel empty-state"><h3>No campaign matches “{query.trim()}”</h3><p className="muted">Try another name, or clear the search to see every campaign.</p>
            <div className="btn-row empty-actions"><button className="btn btn-primary" onClick={() => setQuery('')}>Clear search</button></div></div>
        ) : backendStatus === 'ready' ? (
          <div className="panel empty-state"><h3>No campaigns yet</h3><p className="muted">Start the first preorder, or see the labelled example on the homepage.</p>
            <div className="btn-row empty-actions"><button className="btn btn-primary" onClick={() => go('/create')}>Create a preorder</button><button className="btn" onClick={() => go('/')}>See homepage example</button></div></div>
        ) : <BackendRequired title="Campaigns are loading" />}
        <Note>Not a marketplace. Sellers bring their own buyers with a campaign link.</Note>
      </section>
    );
  }

  const cartItems = selected.variants
    .map((x, i) => ({ variantId: i, name: x.name, price: x.price, qty: cart[i] || 0 }))
    .filter((x) => x.qty > 0);
  const cartUnits = cartItems.reduce((sum, x) => sum + x.qty, 0);
  const productTotal = cartItems.reduce((sum, x) => sum + x.price * x.qty, 0);
  const shippingTotal = cartUnits > 0 && selected.shippingEnabled ? selected.shippingFlat : 0;
  const grandTotal = productTotal + shippingTotal;
  const setQty = (i: number, next: number, stockLeft: number) => {
    const capped = Math.max(0, Math.min(100, stockLeft, next));
    setCart((prev) => ({ ...prev, [i]: capped }));
  };
  const stepQty = (i: number, delta: number, stockLeft: number) =>
    setCart((prev) => ({ ...prev, [i]: Math.max(0, Math.min(100, stockLeft, (prev[i] || 0) + delta)) }));
  const joinable = selected.phase === 'open';
  return (
    <section className="section dash-page">
      <BackButton label={wallet ? 'All campaigns' : 'Back to homepage'} onClick={back} />
      <PageHead eyebrow="Campaign" title={selected.title} sub={selected.description} />
      <div className="detail-grid">
        <div className="detail-main">
          <CampaignGallery campaign={selected} />
          <div className="panel ledger-scoreboard">
            <Progress campaign={selected} compact />
            <div className="ledger-columns">
              <div><span>Locked</span><strong>{fmt(selected.raised)} XLM</strong></div>
              <div><span>Buyers</span><strong>{selected.buyers}</strong></div>
              <div><span>Maximum</span><strong>{selected.hardUnits} units</strong></div>
              <div><span>Ships by</span><strong>{selected.shipsBy}</strong></div>
            </div>
          </div>
          <CampaignComments campaignId={selected.id} />
        </div>
        <div className="detail-side">
          <div className="panel join-panel">
            <CreatorIdentity campaign={selected} />
            <div className="join-head"><h3>Join this preorder</h3><button type="button" className="comment-jump" onClick={scrollToComments}>Comments</button></div>
            {selected.variants.length ? (<>
              <span className="join-label">Pick sizes and colors</span>
              <div className="cart-rows" role="group" aria-label="Choose quantities per variant">
                {selected.variants.map((x, i) => {
                  const stockLeft = x.quota > 0 ? Math.max(0, x.quota - x.claimed) : 100;
                  const soldOut = stockLeft <= 0;
                  const qty = cart[i] || 0;
                  return (
                    <div key={`${x.name}-${i}`} className={`cart-row ${qty > 0 ? 'picked' : ''}`}>
                      <div className="cart-row-main">
                        <strong>{x.name}</strong>
                        <span className="cart-row-price">
                          <svg className="xlm-icon" viewBox="0 0 24 24" role="img" aria-label="XLM"><circle cx="12" cy="12" r="9" /><path d="M4.8 15.2 15.2 4.8M8.8 19.2 19.2 8.8" /></svg>
                          {fmt(x.price)} XLM
                        </span>
                        <small>{soldOut ? 'Sold out' : `${x.claimed} of ${x.quota} claimed`}</small>
                      </div>
                      <div className="cart-stepper">
                        <button type="button" aria-label={`Remove one ${x.name}`} disabled={!joinable || qty <= 0}
                          onClick={() => stepQty(i, -1, stockLeft)}>-</button>
                        <input type="number" inputMode="numeric" min={0} max={stockLeft} disabled={!joinable || soldOut}
                          aria-label={`Quantity for ${x.name}`} value={qty}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => setQty(i, Number(e.target.value) || 0, stockLeft)} />
                        <button type="button" aria-label={`Add one ${x.name}`} disabled={!joinable || soldOut || qty >= stockLeft}
                          onClick={() => stepQty(i, 1, stockLeft)}>+</button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="join-summary cart-summary" aria-label="Order total">
                {cartItems.map((x) => (
                  <span key={x.variantId}>{x.name} x {x.qty} <strong>{fmt(x.price * x.qty)} XLM</strong></span>
                ))}
                <span>Product, {cartUnits} {cartUnits === 1 ? 'item' : 'items'} <strong>{fmt(productTotal)} XLM</strong></span>
                <span>Shipping, flat once <strong>{shippingTotal ? `${fmt(shippingTotal)} XLM` : 'No charge'}</strong></span>
                <span className="join-total">Total shown <strong>{fmt(grandTotal)} XLM</strong></span>
              </div>
              {cartUnits === 0 && <Note>Add at least one item. Mix sizes and colors in one order, shipping stays one flat price.</Note>}
              {shippingTotal > 0 && <Note>Shipping is one flat price for this whole order. It is recorded with your order, but it is not locked in the Stellar contract yet. The amount you sign now is the product total, {fmt(productTotal)} XLM.</Note>}
            </>) : <Note>No variant is available for this campaign yet.</Note>}
            {!joinable && <Note>This campaign is {selected.phase}. Joining is closed.</Note>}
            {joinable && !wallet && <><WalletButton stay /><Note>Pick your sizes, colors, and total first. Connect only when you are ready to sign.</Note></>}
            {wallet && <LivePanel campaign={selected} campaignId={selected.id} cartItems={cartItems}
              shippingFlat={shippingTotal} context="campaign" embedded />}
            <p className="official-link-note">
              {selected.officialLinkStatus === 'confirmed' ? '✓ Campaign link confirmed in the creator official bio/post.' : 'Campaign link not confirmed in an official bio/post yet.'}
              {selected.officialLinkStatus === 'confirmed' && selected.officialLinkUrl && <> <a href={selected.officialLinkUrl} target="_blank" rel="noreferrer">Open it</a></>}
            </p>
            <div className="creator-alert checked-alert" role="note"><strong>Before you lock</strong><ul><li>Trust this creator, or saw this campaign in their official post or bio.</li><li>Vavia gives the contract and tools, and is not responsible for the creator, product, production, or delivery.</li><li>Miss the minimum: 100% back. Production money released cannot be pulled back.</li></ul></div>
          </div>
        </div>
      </div>
    </section>
  );
}
