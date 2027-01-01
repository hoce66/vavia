import { useEffect, useMemo, useState } from 'react';
import { Avatar, BackButton, BackendRequired, CampaignCard, CampaignGallery, CreatorIdentity, Guard, LivePanel, Note, PageHead, Progress, WalletButton, XlmCoin, go, useWallet } from '../components/ui';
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
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('vavia-open-comments', show);
    return () => window.removeEventListener('vavia-open-comments', show);
  }, []);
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
      <div className="comments-head"><h3>Comments</h3><span>{comments.length}</span>
        <button type="button" className="comment-toggle" aria-expanded={open}
          onClick={() => setOpen(!open)}>{open ? 'Hide comments' : 'Show comments'}</button></div>
      {open && <>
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
      </>}
    </section>
  );
}

export default function Campaign() {
  const { campaigns, backendStatus } = useStore();
  const wallet = useWallet();
  const [selectedId, setSelectedId] = useState<number | null>(() => campaignIdFromHash());
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<number[]>([]);
  const [pickedSize, setPickedSize] = useState('');
  const [pickedColor, setPickedColor] = useState('');
  const selected: CampaignType | null = campaigns.find((x) => x.id === selectedId) || null;
  const shown = useMemo(() => campaigns.filter((x) => x.title.toLowerCase().includes(query.trim().toLowerCase())), [campaigns, query]);

  useEffect(() => {
    const onHash = () => setSelectedId(campaignIdFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => { setCart([]); setPickedSize(''); setPickedColor(''); }, [selectedId]);

  const open = (id: number) => { window.location.hash = `/campaign?id=${id}`; };
  const back = () => { window.location.hash = wallet ? '/campaign' : '/'; };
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

  const qtys = selected.variants.map((_, i) => cart[i] || 0);
  const cartUnits = qtys.reduce((a, b) => a + b, 0);
  const setQty = (i: number, value: number) => {
    const v = selected.variants[i];
    const remaining = v && v.quota > 0 ? Math.max(0, v.quota - v.claimed) : 10;
    const cap = Math.min(10, remaining);
    setCart((prev) => selected.variants.map((_, x) => (x === i
      ? Math.max(0, Math.min(cap, Math.floor(value) || 0)) : prev[x] || 0)));
  };
  const shippingOn = selected.shippingEnabled || selected.variants.some((x) => x.shippingEnabled);
  const shippingFlat = shippingOn
    ? (selected.shippingFlat || selected.variants.find((x) => x.shippingFlat)?.shippingFlat || 0) : 0;
  // Exact stroops so the shown total is the signed total, shipping once.
  const stroopsOf = (xlm: number) => {
    const text = String(xlm);
    if (!/^\d+(\.\d{1,7})?$/.test(text)) return BigInt(Math.round(xlm * 10_000_000));
    const [whole, frac = ''] = text.split('.');
    return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0'));
  };
  const fmtStroops = (stroops: bigint) => {
    const whole = stroops / 10_000_000n;
    const frac = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
    return frac ? `${whole.toLocaleString('en-US')}.${frac}` : whole.toLocaleString('en-US');
  };
  const productStroops = selected.variants.reduce(
    (sum, x, i) => sum + stroopsOf(x.price) * BigInt(qtys[i]), 0n);
  const shippingStroops = cartUnits > 0 ? stroopsOf(shippingFlat) : 0n;
  const grandStroops = productStroops + shippingStroops;
  const joinable = selected.phase === 'open';
  // Shopee order: size first, then the colours that exist in that
  // size. A sold-out colour stays visible but grey and unpressable,
  // so buyers see it existed instead of wondering where it went.
  // Legacy campaigns stored the option only in the variant name
  // (S, M, Paperback). Treat that name as the single option axis so
  // every legacy variant stays pickable, not only the first.
  const pickerVariants = selected.variants.map((v) => ({
    ...v,
    color: v.color || (!v.size && selected.variants.length > 1 ? v.name : ''),
  }));
  const sizeOptions = [...new Set(pickerVariants.map((v) => v.size || '').filter(Boolean))];
  const colorOptions = [...new Set(pickerVariants
    .filter((v) => !sizeOptions.length || (v.size || '') === pickedSize)
    .map((v) => v.color || '').filter(Boolean))];
  const allColors = [...new Set(pickerVariants.map((v) => v.color || '').filter(Boolean))];
  const variantIndex = (size: string, color: string) => pickerVariants.findIndex(
    (v) => (v.size || '') === size && (v.color || '') === color);
  const soldOutAt = (i: number) => i < 0 || (selected.variants[i].quota > 0
    && selected.variants[i].claimed >= selected.variants[i].quota);
  const sizeSoldOut = (size: string) => selected.variants
    .every((v, i) => (v.size || '') !== size || soldOutAt(i));
  const pickedIndex = variantIndex(sizeOptions.length ? pickedSize : '', allColors.length ? pickedColor : '');
  const pickedReady = pickedIndex >= 0
    && (!sizeOptions.length || Boolean(pickedSize))
    && (!allColors.length || Boolean(pickedColor));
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
            {selected.variants.length ? (<>
              {sizeOptions.length > 0 && (<>
                <span className="join-label">1. Pick a size</span>
                <div className="pick-chips" role="group" aria-label="Size">
                  {sizeOptions.map((size) => {
                    const out = sizeSoldOut(size);
                    return (
                      <button type="button" key={size} disabled={!joinable || out}
                        className={`pick-chip${pickedSize === size ? ' picked' : ''}${out ? ' sold-out' : ''}`}
                        aria-pressed={pickedSize === size}
                        onClick={() => { setPickedSize(size); setPickedColor(''); }}>
                        {size}{out ? ' · sold out' : ''}
                      </button>
                    );
                  })}
                </div>
              </>)}
              {allColors.length > 0 && (<>
                <span className="join-label">{sizeOptions.length ? '2. Pick a colour' : 'Pick an option'}</span>
                {sizeOptions.length > 0 && !pickedSize
                  ? <Note>Pick a size first. Colours and stock for that size appear here.</Note>
                  : (
                    <div className="pick-chips" role="group" aria-label="Colour">
                      {(sizeOptions.length ? colorOptions : allColors).map((color) => {
                        const i = variantIndex(sizeOptions.length ? pickedSize : '', color);
                        const out = soldOutAt(i);
                        const v = i >= 0 ? pickerVariants[i] : null;
                        return (
                          <button type="button" key={color} disabled={!joinable || out}
                            className={`pick-chip${pickedColor === color ? ' picked' : ''}${out ? ' sold-out' : ''}`}
                            aria-pressed={pickedColor === color}
                            onClick={() => setPickedColor(color)}>
                            {v?.image && <img className="pick-thumb" src={v.image} alt="" />}
                            {color}{out ? ' · sold out' : v ? ` · ${fmt(v.price)} XLM` : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}
              </>)}
              {pickedReady && (() => {
                const i = pickedIndex;
                const x = selected.variants[i];
                const out = soldOutAt(i);
                const remaining = x.quota > 0 ? Math.max(0, x.quota - x.claimed) : null;
                return (
                  <div className="cart-rows">
                    <div className={`cart-row${qtys[i] > 0 ? ' picked' : ''}`}>
                      <div className="cart-row-main">
                        {x.image && <img className="cart-thumb" src={x.image} alt="" />}
                        <strong>{x.name}</strong>
                        <small><XlmCoin size={13} /> {fmt(x.price)} XLM{remaining !== null ? ` · ${remaining} left` : ''}{out ? ' · sold out' : ''}</small>
                        {qtys[i] > 0 && <em className="cart-line-total">= {fmtStroops(stroopsOf(x.price) * BigInt(qtys[i]))} XLM</em>}
                      </div>
                      <div className="cart-stepper">
                        <button type="button" aria-label={`One less ${x.name}`} disabled={!joinable || qtys[i] === 0}
                          onClick={() => setQty(i, qtys[i] - 1)}>-</button>
                        <input type="number" inputMode="numeric" min={0} max={10} aria-label={`Quantity for ${x.name}`}
                          disabled={!joinable || out} value={qtys[i]}
                          onFocus={(e) => e.target.select()} onChange={(e) => setQty(i, Number(e.target.value))} />
                        <button type="button" aria-label={`One more ${x.name}`} disabled={!joinable || out || qtys[i] >= 10}
                          onClick={() => setQty(i, qtys[i] + 1)}>+</button>
                      </div>
                    </div>
                  </div>
                );
              })()}
              {qtys.some((q, i) => q > 0 && i !== pickedIndex) && (
                <div className="cart-picked-lines" aria-label="Also in your preorder">
                  <span className="join-label">Also picked</span>
                  {selected.variants.map((x, i) => qtys[i] > 0 && i !== pickedIndex ? (
                    <div className="cart-picked-line" key={`${x.name}-${i}`}>
                      <span>{x.name} x {qtys[i]}</span>
                      <strong>{fmtStroops(stroopsOf(x.price) * BigInt(qtys[i]))} XLM</strong>
                      <button type="button" className="cart-remove" aria-label={`Remove ${x.name}`}
                        onClick={() => setQty(i, 0)}>Remove</button>
                    </div>
                  ) : null)}
                </div>
              )}
              <div className="join-summary" aria-label="Order total">
                <span>Product ({cartUnits}) <strong>{fmtStroops(productStroops)} XLM</strong></span>
                <span>Shipping (flat, once) <strong>{shippingStroops ? `${fmtStroops(shippingStroops)} XLM` : 'No charge'}</strong></span>
                <span className="join-total">Total you sign <strong><XlmCoin size={18} /> {fmtStroops(grandStroops)} XLM</strong></span>
              </div>
              {cartUnits === 0 && <Note>{sizeOptions.length && !pickedSize ? 'Pick a size, then a colour, then a quantity.' : 'Pick at least one quantity to join.'}</Note>}
              {shippingStroops > 0n && <Note>Shipping is charged once, on your first order here.</Note>}
            </>) : <Note>No variant is available for this campaign yet.</Note>}
            {!joinable && <Note>This campaign is {selected.phase}. Joining is closed.</Note>}
            {joinable && !wallet && <><WalletButton stay /><Note>Pick your variants and total first. Connect only when you are ready to sign.</Note></>}
            {wallet && cartUnits > 0 && <LivePanel campaign={selected} campaignId={selected.id}
              cart={qtys} shippingFlat={shippingFlat} context="campaign" embedded />}
            <p className="official-link-note">
              {selected.officialLinkStatus === 'confirmed' ? '✓ Campaign link confirmed in the creator official bio/post.' : 'Campaign link not confirmed in an official bio/post yet.'}
              {selected.officialLinkStatus === 'confirmed' && selected.officialLinkUrl && <> <a href={selected.officialLinkUrl} target="_blank" rel="noreferrer">Open it</a></>}
            </p>
            <div className="creator-alert checked-alert" role="note"><strong>Before you lock</strong><ul><li>Trust this creator, or saw this campaign in their official post or bio.</li><li>Vavia gives the contract and tools, and is not responsible for the creator, product, production, or delivery.</li><li>Miss the minimum: claim back 100% of product money plus shipping locked; the Stellar network fee is not refunded. Production money released cannot be pulled back.</li></ul></div>
          </div>
        </div>
      </div>
    </section>
  );
}
