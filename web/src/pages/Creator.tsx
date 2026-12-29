import { useEffect, useState } from 'react';
import { Avatar, BackButton, BackendRequired, CampaignCard, Note, PageHead, creatorName, go, useWallet } from '../components/ui';
import { shortAddress } from '../lib/config';
import { fmt, useStore } from '../lib/state';

function sellerFromHash() {
  const query = window.location.hash.split('?')[1] || '';
  return new URLSearchParams(query).get('seller') || '';
}

const providerLabel = (provider: string) =>
  provider === 'x' ? 'X' : provider.charAt(0).toUpperCase() + provider.slice(1);

// Public creator profile. Everything here is already public on the
// campaign pages: photo, name, connected socials, verification
// badge, and their campaigns. No private buyer data.
export default function Creator() {
  const wallet = useWallet();
  const { campaigns, backendStatus } = useStore();
  const [seller, setSeller] = useState(sellerFromHash);
  useEffect(() => {
    const onHash = () => setSeller(sellerFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const mine = campaigns.filter((x) => x.seller === seller);
  const first = mine[0];
  const identities = first?.sellerIdentities || [];
  const primary = identities[0];
  const name = first ? creatorName(first) : `Creator ${shortAddress(seller)}`;
  const verified = mine.some((x) => x.identityVerified);
  const buyers = mine.reduce((sum, x) => sum + x.buyers, 0);
  const units = mine.reduce((sum, x) => sum + x.units, 0);
  const locked = mine.reduce((sum, x) => sum + x.raised, 0);
  return (
    <section className="section dash-page">
      <BackButton label={wallet ? 'All campaigns' : 'Back to homepage'} onClick={() => go(wallet ? '/campaign' : '/')} />
      <PageHead eyebrow="Creator" title={name} sub="Public profile. Campaigns, socials, and verification." />
      {!first ? (
        backendStatus === 'ready'
          ? <div className="panel empty-state"><h3>No campaigns from this creator yet</h3>
              <p className="muted">When they open a preorder, it will show up here.</p>
              <div className="btn-row empty-actions"><button className="btn btn-primary" onClick={() => go(wallet ? '/campaign' : '/')}>{wallet ? 'All campaigns' : 'Back to homepage'}</button></div></div>
          : <BackendRequired title="Creator profile is loading" />
      ) : (<>
        <div className="creator-hero">
          <Avatar name={name} color={first.sellerAvatarColor} image={first.sellerAvatarImage} className="creator-hero-pp" />
          <div className="creator-hero-text">
            <strong>{name}</strong>
            <span className="creator-hero-wallet">Wallet {shortAddress(seller)}</span>
            {identities.length > 0 && (
              <span className="creator-socials">
                {identities.map((id) => (
                  <span key={id.provider}>{providerLabel(id.provider)} @{id.handle.replace(/^@/, '')}</span>
                ))}
              </span>
            )}
            <span className={verified ? 'vavia-badge verified' : 'vavia-badge'}>
              {verified ? '✓ Vavia verified' : 'Not verified yet'}
            </span>
          </div>
          <div className="creator-hero-stats">
            <span><strong>{mine.length}</strong><small>Campaigns</small></span>
            <span><strong>{buyers}</strong><small>Buyers</small></span>
            <span><strong>{units}</strong><small>Units</small></span>
            <span><strong>{fmt(locked)} XLM</strong><small>Locked</small></span>
          </div>
        </div>
        <h3 className="creator-campaigns-title">Campaigns by {name}</h3>
        <div className="show-grid">
          {mine.map((x) => <CampaignCard key={x.id} campaign={x} onOpen={() => { window.location.hash = `/campaign?id=${x.id}`; }} />)}
        </div>
        <Note>Badge means the creator proved control of their official account and campaign link. It is not a delivery guarantee. Know your creator before you preorder.</Note>
      </>)}
    </section>
  );
}
