import { useEffect, useMemo, useState } from 'react';
import { BackButton, BackendRequired, CampaignCard, HoodieCard, LivePanel, Note, PageHead, PhasePill, Progress, WalletButton, go, useWallet } from '../components/ui';
import { feeOf, fmt, productionOf, useStore, type Campaign as CampaignType } from '../lib/state';

function campaignIdFromHash() {
  const query = window.location.hash.split('?')[1] || '';
  const id = Number(new URLSearchParams(query).get('id'));
  return Number.isInteger(id) && id > 0 ? id : null;
}

export default function Campaign() {
  const { campaigns, backendStatus } = useStore();
  const wallet = useWallet();
  const [selectedId, setSelectedId] = useState<number | null>(() => campaignIdFromHash());
  const [query, setQuery] = useState('');
  const [variant, setVariant] = useState(0);
  const [qty, setQty] = useState(1);
  const [zoneName, setZoneName] = useState('');
  const selected: CampaignType | null = campaigns.find((x) => x.id === selectedId) || null;
  const shown = useMemo(() => campaigns.filter((x) => x.title.toLowerCase().includes(query.trim().toLowerCase())), [campaigns, query]);

  useEffect(() => {
    const onHash = () => setSelectedId(campaignIdFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => { setVariant(0); setQty(1); setZoneName(''); }, [selectedId]);

  const open = (id: number) => { window.location.hash = `/campaign?id=${id}`; };
  const back = () => { window.location.hash = '/campaign'; };

  if (!selected) {
    const searching = query.trim().length > 0;
    return (
      <section className="section dash-page">
        <PageHead eyebrow="Campaigns" title="Preorders open now" sub="Pick one to see the creator, target, price, and join form."
          action={<button className="btn btn-primary" onClick={() => go('/create')}>Create a preorder</button>} />
        <div className="campaign-divider" aria-hidden="true"><span>CAMPAIGN</span></div>
        {campaigns.length > 1 && (
          <div className="toolbar"><input aria-label="Search campaigns" placeholder="Search campaigns" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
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

  const v = selected.variants[variant] || selected.variants[0];
  const zones = v?.shippingZones?.length ? v.shippingZones : selected.shippingZones;
  const shippingOn = v?.shippingEnabled ?? selected.shippingEnabled;
  const zone = shippingOn ? zones.find((z) => z.name === zoneName) || zones[0] : undefined;
  const shippingPerUnit = zone?.price || 0;
  const productTotal = (v?.price || 0) * qty;
  const shippingTotal = shippingPerUnit * qty;
  const grandTotal = productTotal + shippingTotal;
  return (
    <section className="section dash-page">
      <BackButton label="All campaigns" onClick={back} />
      <PageHead eyebrow="Campaign" title={selected.title} sub={selected.description}
        action={<PhasePill phase={selected.phase} />} />
      <div className="campaign-divider" aria-hidden="true"><span>CAMPAIGN</span></div>
      <div className="detail-grid">
        <div className="detail-main">
          <HoodieCard campaign={selected} />
          <div className="panel ledger-scoreboard">
            <Progress campaign={selected} compact />
            <div className="ledger-columns">
              <div><span>Locked</span><strong>{fmt(selected.raised)} XLM</strong></div>
              <div><span>Buyers</span><strong>{selected.buyers}</strong></div>
              <div><span>Maximum</span><strong>{selected.hardUnits} units</strong></div>
              <div><span>Ships by</span><strong>{selected.shipsBy}</strong></div>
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
            {v ? (<>
              <div className="variant-list">
                {selected.variants.map((x, i) => (
                  <button key={`${x.name}-${i}`} type="button" className={`variant ${i === variant ? 'selected' : ''}`} onClick={() => { setVariant(i); setZoneName(''); }}>
                    <span className="variant-name">{x.name}<small>{x.claimed} / {x.quota} claimed</small></span><strong className="variant-price">{fmt(x.price)} XLM</strong>
                  </button>
                ))}
              </div>
              {shippingOn && zones.length > 0 && (
                <label className="zone-field">Shipping zone
                  <select value={zone?.name || ''} onChange={(e) => setZoneName(e.target.value)}>
                    {zones.map((z) => <option key={z.name} value={z.name}>{z.name}, +{fmt(z.price)} XLM each</option>)}
                  </select>
                </label>
              )}
              <div className="form-grid">
                <label>Quantity<input type="number" min={1} max={10} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} /></label>
                <label>Product<input readOnly value={`${fmt(productTotal)} XLM`} /></label>
                <label>Shipping<input readOnly value={shippingTotal ? `${fmt(shippingTotal)} XLM` : 'No charge'} /></label>
                <label>Total<input readOnly value={`${fmt(grandTotal)} XLM`} /></label>
              </div>
            </>) : <Note>No variant is available for this campaign yet.</Note>}
            {!wallet && <><WalletButton /><Note>Pick your variant and total first. Connect only when you are ready to sign.</Note></>}
            <Note>Miss the minimum and every buyer claims 100% back. Fee {fmt(feeOf(selected.raised))} XLM only if funded, production release {fmt(productionOf(selected.raised))} XLM. Know your creator first, released production money cannot be pulled back.</Note>
          </div>
          {wallet && <LivePanel campaign={selected} campaignId={selected.id} variantId={variant} quantity={qty}
            shippingZone={zone?.name || ''} shippingPerUnit={shippingPerUnit} context="campaign" />}
        </div>
      </div>
    </section>
  );
}
