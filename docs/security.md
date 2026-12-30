# Vavia Security

Security is the first gate. A critical finding stops a release.

## Threat model
Assets: buyer funds locked in the contract, seller production payout,
fee recipient payout, buyer personal data (address, phone, tracking),
and wallet signing authority.

Adversaries: a seller who disappears after production release, a
buyer who disputes after delivery, an arbiter who splits unfairly,
alt wallets faking demand, a malicious campaign link, XSS in seller
copy, a compromised dependency, and anyone reading public chain data
to profile buyers.

## Controls in place
- Contract: immutable terms, no admin function, locked fee recipient locked
  in the constructor at deployment; sellers cannot choose or change it, seller/arbiter/fee/supplier must differ and cannot buy,
  soft cap in units and funds, hard caps, bounded production share
  (10-70%), review and ship windows, staged release, pull refunds,
  dispute freeze, TTL guarantee with a permissionless keeper.
- Negative controls in tests: early release, cap overflow, cancel
  after soft cap, wrong-party dispute, cancelled-buyer dispute/confirm/claim,
  double refund/release,
  non-arbiter resolution.
- Wallet: Freighter only, testnet passphrase pinned and checked
  before signing, live campaign reviewed in the UI (seller, arbiter,
  locked fee recipient, supplier, price, total, caps, deadline,
  terms fingerprint) with explicit confirmation, simulation before
  the wallet prompt, prepared network fee capped at 1 XLM, no
  private key in the browser, repo, or MCP arguments.
- Frontend: React escaping, no raw HTML injection, strict CSP,
  system fonts (no third-party font requests), no analytics,
  https-only tracking links, CSV quoting with formula-injection
  guard, buyer address is encrypted in the buyer browser for the seller only, the server stores ciphertext, and owner/support cannot read it. Pickup code avoids a home address. Private rows delete after receipt plus dispute window or dispute resolution, leaving anonymous aggregate proof only. Homepage
  and How are public; dashboards and actions require a connected
  Freighter wallet.
- MCP/CLI: read-only and prepare tools never open key files and need
  a public VAVIA_SOURCE. MCP signing tools are disabled by default;
  the operator must set VAVIA_MCP_ALLOW_SIGNING=1, allowlist campaigns
  (VAVIA_MCP_CAMPAIGN_ALLOWLIST, required), and cap quantity and value
  (VAVIA_MCP_MAX_QTY, VAVIA_MCP_MAX_VALUE_STROOPS). Create, extend-ttl,
  and resolve each need a separate opt-in. Malformed secrets produce a generic
  error that never echoes the input.
- Owner console: read-only public aggregates. No fund movement, no
  campaign edits, no personal data.

## Honest limits
Testnet only, not externally audited, not mainnet-ready. Production
funds already released cannot be clawed back. The arbiter is trusted
and has no bond or appeal. Alt wallets can fake part of a target.
Buyer wallet addresses and amounts are public on Stellar.

## Mainnet gate
External contract audit, dependency audit with pinned versions,
privacy review of survey storage and deletion, salted shipment and
update fingerprints (never hash a bare tracking number), anti-grief
dispute design, dependency audits (npm audit and cargo-audit were
unavailable in the build environment), rate and abuse limits
on any hosted API, incident response, legal review of escrow and
consumer-protection duties in each market, and a funded TTL keeper.
No mainnet claim before all of these pass.

## Anti-bot checks

Comments, support tickets and replies, and campaign creation are
wallet-authenticated and rate limited per wallet and per IP in the
backend. Cloudflare Turnstile is wired into those three forms. To turn
it on, create a Turnstile widget for the Vavia hostname in Cloudflare,
put its public site key in the web build as `VITE_TURNSTILE_SITE_KEY`,
and put its secret key in Supabase Edge Function secrets as
`VAVIA_TURNSTILE_SECRET_KEY`. The backend verifies every token with
Cloudflare and fails closed once that secret exists. Never commit the
secret key.
