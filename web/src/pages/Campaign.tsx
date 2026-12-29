import { useMemo, useState } from 'react';
import { BackButton, BackendRequired, CampaignCard, HoodieCard, LivePanel, Note, PageHead, PhasePill, Stat, WalletButton, go, useWallet } from '../components/ui';
import { feeOf, fmt, productionOf, useStore, type Campaign as CampaignType } from '../lib/state';

export default function Campaign() {
  const { campaigns, c, backendStatus } = useStore();
  const wallet = useWallet();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [variant, setVariant] = useState(0);
  const [qty, setQty] = useState(1);
  const list = campaigns.length ? campaigns : c ? [c] : [];
  const selected: CampaignType | null = list.find((x) => x.id === selectedId) || null;
  const shown = useMemo(() => list.filter((x) => x.title.toLowerCase().includes(query.toLowerCase())), [list, query]);

  if (!selected) {
    return (
      <section className="section dash-page">
        <PageHead eyebrow="Campaigns" title="Preorders open now" sub="Pick one to see the creator, target, and join form."
          action={<button className="btn btn-primary" onClick={() => go('/create')}>Create a preorder</button>} />
        {list.length > 1 && (
          <div className="toolbar"><input aria-label="Search campaigns" placeholder="Search campaigns" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
        )}
        {shown.length ? (
          <div className="show-grid">{shown.map((x) => <CampaignCard key={x.id} campaign={x} onOpen={() => { setSelectedId(x.id); setVariant(0); setQty(1); }} />)}</div>
        ) : backendStatus === 'ready' ? (
          <div className="panel empty-state"><h3>No campaigns yet</h3><p className="muted">Start the first preorder, or see the example on the homepage.</p>
            <div className="btn-row empty-actions"><button className="btn btn-primary" onClick={() => go('/create')}>Create a preorder</button><button className="btn" onClick={() => go('/')}>See the example</button></div></div>
        ) : <BackendRequired title="Campaigns are loading" />}
        <Note>Not a marketplace. Sellers bring their own buyers with a campaign link.</Note>
      </section>
    );
  }

  const v = selected.variants[variant] || selected.variants[0];
  return (
    <section className="section dash-page">
      <BackButton label="All campaigns" onClick={() => setSelectedId(null)} />
      <PageHead eyebrow="Campaign" title={selected.title} sub={selected.description}
        action={<PhasePill phase={selected.phase} />} />
      <div className="detail-grid">
        <div className="detail-main">
          <HoodieCard />
          <div className="panel">
            <h3>Campaign facts</h3>
            <div className="stats">
              <Stat label="Locked" value={`${fmt(selected.raised)} XLM`} />
              <Stat label="Minimum" value={`${selected.softUnits} units`} />
              <Stat label="Maximum" value={`${selected.hardUnits} units`} />
              <Stat label="Ships by" value={selected.shipsBy} />
            </div>
          </div>
        </div>
        <div className="detail-side">
          <div className="panel join-panel">
            <h3>Join this preorder</h3>
            <div className="identity-proof" aria-label="Creator identity verification">
              {selected.identityVerified ? <span className="verified-badge">✓ Verified identity</span> : <span className="unverified-badge">Identity not verified yet</span>}
              {selected.sellerIdentities.map((id) => <span className="official-handle" key={id.provider}>{id.provider === 'x' ? 'X' : id.provider[0].toUpperCase() + id.provider.slice(1)}: <strong>@{id.handle.replace(/^@/, '')}</strong></span>)}
              <span className={selected.officialLinkStatus === 'confirmed' ? 'link-confirmed' : 'link-pending'}>
                {selected.officialLinkStatus === 'confirmed' ? '✓ Link confirmed in official bio/post' : 'Official bio/post link not confirmed'}
              </span>
              {selected.officialLinkUrl && <a href={selected.officialLinkUrl} target="_blank" rel="noreferrer">Open official bio/post</a>}
            </div>
            {wallet && v ? (<>
              <div className="variant-list">
                {selected.variants.map((x, i) => (
                  <button key={x.name} className={`variant ${i === variant ? 'selected' : ''}`} onClick={() => setVariant(i)}>
                    <span>{x.name}<small>{x.claimed} / {x.quota} claimed</small></span><strong>{x.price} XLM</strong>
                  </button>
                ))}
              </div>
              <div className="form-grid">
                <label>Quantity<input type="number" min={1} max={10} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} /></label>
                <label>Total<input readOnly value={`${fmt(v.price * qty)} XLM`} /></label>
              </div>
            </>) : <WalletButton />}
            <Note>Miss the minimum and every buyer claims 100% back. Fee {fmt(feeOf(selected.raised))} XLM only if funded, production release {fmt(productionOf(selected.raised))} XLM. Know your creator first, released production money cannot be pulled back.</Note>
          </div>
          {wallet && <LivePanel campaignId={selected.id} variantId={variant} quantity={qty} />}
        </div>
      </div>
    </section>
  );
}
