# Vavia, complete group preorder lifecycle on Stellar

Preorder together. Nobody pays alone.

Vavia helps creators, communities, small brands, indie authors, bands, classes, and co-ops fund real products before production starts. A seller opens a group preorder with a price, minimum target, maximum cap, and deadline. Buyers contribute to a Soroban contract instead of paying the seller directly. Everyone sees the same progress.

If the minimum target fails, buyers can claim back 100 percent of principal and Vavia charges no fee. If the target succeeds, the seller is paid in stages: first for production, then the remaining funds after shipment and buyer confirmation or review-window expiry. A named arbiter can resolve a dispute over funds still locked.

Vavia is a group preorder escrow rail and seller campaign tool, not a marketplace: no public catalog, product search, seller ranking, cross-seller cart, or promise to find buyers. Sellers bring their own buyers through their campaign link. The campaign price is the locked product price; delivery cost is outside the contract or included in the seller's price, and tracking is a fulfillment status only: the seller enters any carrier name, a tracking number, and an optional tracking link, shown privately to that buyer while the public sees only shipped status and a fingerprint. Vavia does not integrate with carriers and holds no shipping money.

This is not a token presale. Buyers preorder real products such as hoodies, books, vinyl, class kits, or co-op harvest boxes.

## Fee

Vavia charges **2.5 percent of a successful campaign**, paid by the seller from the payout. Buyers pay only the listed price. Failed campaigns have a zero Vavia fee and full buyer refunds.

## How it works

1. The seller creates a campaign. Variant prices and stock, soft cap in units and funds, hard cap, deadline, production share, seller, supplier production payee, arbiter, and terms hash are recorded. The 2.5 percent fee recipient is the fee recipient locked in the contract constructor at deployment; sellers cannot choose or redirect it in the contract.
2. Buyers contribute variant units before the deadline. Contributions are locked in the contract, capped per variant and by the campaign hard cap, and can be cancelled before the soft cap is met.
3. After the deadline, a failed campaign opens full principal refunds. A successful campaign releases the production share of the net payout and the 2.5 percent fee.
4. The seller records production updates and a private tracking commitment per buyer. Buyers confirm receipt, or the final release opens after the review window.
5. A dispute freezes remaining locked funds. The named arbiter splits that remainder between seller and buyers; buyer shares are claimable pro rata.

Seller, arbiter, and fee recipient must be different addresses and cannot buy into their own campaign. Campaign terms have no edit function. Production share is bounded to 10-70 percent, review window to 1-14 days, shipping window to 1-45 days, and campaign deadline to 45 days, so staged release cannot be configured away.

## Testnet proof

Contract: `CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A`

Explorer: https://stellar.expert/explorer/testnet/contract/CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A

Wasm hash: `82d867100ea60eb36b2a74cecbfcc559f39c6e3d1f5d208834f5a3fd5c194bb3`

Upload transaction: `37ea1dfcf7c0a994e9da63665a7285a4537f1cb99934df53abeadff62ef4c3b4`. Deploy transaction: `df5539c5ab1db91bdc83ba3599c88e5ffcb76ed13033b4a48e08728703bcd8f2`. The constructor locks both the token and the locked fee recipient.

The proof run used the Stellar testnet XLM SAC. The contract token is set by constructor, so the same design can bind a standard Stellar token that behaves like a SAC; fee-on-transfer, rebasing, pausable, or blacklist tokens are not supported.

Failed campaign 1:

- Three buyers contributed 0.1 XLM each toward a three-unit and 0.3 XLM soft cap. One buyer cancelled before the soft cap and reclaimed 1,000,000 stroops.
- Deadline passed below target.
- Both remaining buyers reclaimed 1,000,000 stroops each, for 3,000,000 stroops returned in total.
- Fee recipient delta was zero and contract balance returned to zero.
- Refund transactions: `d38d9bdd069cab9ac6739f0ac34984f8bf55bde27a73fba0fcd0ab3f40a3c2a6`, `a4725385febf1825278e3e97408ea7262aa2fd33ddd02c9f283e6cc541c069af`.

Successful campaign 2:

- Three buyers funded four units across three priced variants, 5,500,000 stroops total, meeting both the unit and funds soft caps.
- Production release paid 3,217,500 stroops to the locked supplier payee, 60 percent of the net payout.
- Fee recipient received 137,500 stroops, exactly 2.5 percent.
- Remaining 2,145,000 stroops stayed locked until private tracking commitments and buyer confirmations, then released to the seller in full.
- Final status was `Completed` and contract balance returned to zero.
- Production release: `af93aa870405f9f12fa3ec37836b4cd61316862ef2532d676b531d699aee9946`.

Disputed campaign 3 proved seller dispute after production through MCP, arbiter split of the remaining locked funds, `Resolved` status, and zero final contract balance. Six negative controls were rejected: early production release, variant cap overflow, cancel after soft cap, seller dispute while Open, buyer dispute inside the seven-day production-release window, and production share above the bound.

Twenty unit tests cover failed refunds, staged variant success, review-window final release, dispute freeze and split, seller-silence dispute timing, cancellation before soft cap, immutable terms, parameter bounds, fee deduction on pre-production dispute resolution, ship and arbiter timeouts, variant and hard-cap rejection, early release rejection, double refund or release rejection, non-arbiter resolution rejection, supplier production payee, private survey and tracking hashes, and TTL guarantees.

## Run

Contract tests:

```sh
cargo test -p vavia-preorder
```

Build the contract:

```sh
stellar contract build --package vavia-preorder
```

Read the successful proof campaign:

```sh
VAVIA_PREORDER_CONTRACT_ID=CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A \
.venv-demo/bin/python scripts/preorder.py status --id 2 --source <any-funded-testnet-account>
```

Run the full testnet proof again with throwaway accounts:

```sh
.venv-demo/bin/python scripts/preorder_demo.py
```

Run the React + Vite + TypeScript website:

```sh
cd web
npm ci
npm run dev
```

Then open the printed local URL. The homepage and How it works are public, with an interactive money simulator; campaign preview is limited, and dashboards and actions open only after Freighter connects on testnet. Separate
page components carry the full product: Campaign (variants, contribution,
receipt, both endings, and a live Freighter panel), Create, Seller
dashboard, Buyer order, How it works, Agent/MCP, a read-only Owner
console, and Overlay. Campaign and order data come from the backend database. There is no local demo dataset or browser-storage fallback; if the backend is not hosted, the site says so and does not save private data in the browser. Live actions connect Freighter, pin the Stellar
Testnet passphrase, show the live campaign summary for explicit confirmation, simulate before signing, cap the prepared network fee at 1 XLM, and submit contribute,
refund, production release, and confirmation transactions to the
proof contract. The Stellar SDK loads lazily, only for wallet actions.

## CLI and MCP

`scripts/preorder.py` provides a JSON CLI and MCP stdio server with 24 campaign tools: status, dashboard, receipt, order export, prepare, create, contribute, cancel contribution, survey, production update, refund, production release, shipment, per-buyer shipment, confirmation, final release, dispute, resolution, dispute-share claims, cancel, finalize failed, dispute timeout, ship timeout, and TTL extension. Signer keys come from protected key files or environment variable names. Secrets are never accepted as MCP tool arguments, and malformed secrets fail with a generic error. MCP is read-only and prepare-only by default: signing tools refuse until the operator sets VAVIA_MCP_ALLOW_SIGNING=1 and a required VAVIA_MCP_CAMPAIGN_ALLOWLIST, with quantity and value caps. Create, extend-ttl, and resolve each need a separate opt-in. Read-only tools never open key files; set a public VAVIA_SOURCE.

```sh
.venv-demo/bin/python scripts/preorder_mcp.py
```

## Honest limits

- Stellar testnet only. Not externally audited and not mainnet-ready.
- Vavia provides the contract and tools. It does not run campaigns and is not responsible for creators, products, quality, production, shipping, or promises made outside Vavia. Buyers should join only creators they trust, know outside the platform, or can verify through a solid public track record, including social channels.
- Production funds already released cannot be clawed back by the contract. Staged release limits, but does not remove, seller risk.
- The arbiter is trusted to split remaining locked funds honestly.
- Buyer addresses and campaign amounts are public on Stellar. Shipping addresses and product terms stay off-chain, represented by hashes.
- Campaign volume comes from the backend database, not local demo data. If the backend is not hosted, volume is not invented and private data is not stored in the browser. Live signing is testnet-only and needs Freighter; the page never sees a private key.
- Refunds are pull claims: each buyer signs a claim transaction and pays its small Stellar network fee, so principal returns in full minus that network fee.
- Buyers who already confirmed receipt still share a later dispute pool pro rata.
- Dispute pro-rata division can leave sub-stroop dust locked.
- The owner console is read-only public data. It cannot move funds, edit campaigns, or read buyer personal data.

## License

MIT. See `LICENSE`.

Seller, arbiter, and fee recipient addresses must differ and cannot buy, but one person could still control alt wallets. Vavia does not claim identity-level Sybil resistance.

Vavia does not claim to be the first group preorder pool. Its claim is the complete group preorder lifecycle: variants and stock, soft cap in units and funds, private address survey, order export, production updates, tracking, receipt confirmation or auto-release, remaining-funds dispute, transparent 2.5 percent success fee, buyer receipts, seller dashboard, and MCP operator tools.

Privacy architecture: funds, target, deadline, fee, release, refund, dispute state, and receipt proof live on Stellar. Names, shipping addresses, phone numbers, full tracking numbers, and dispute evidence stay off-chain with seller-limited access and must be encrypted at rest in production. On-chain records contain only survey, shipment, and production-update hashes plus fulfillment status. No shipping address is public.
