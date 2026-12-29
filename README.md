# Vavia

Group preorder escrow on Stellar. Preorder together, or get 100% back.

A creator, community, small brand, indie author, band, class, or co-op opens
a preorder for a real product: price, variants, minimum target, maximum cap,
deadline. Buyers pay into the contract, not to the seller. If the minimum is
missed, every buyer claims their money back in full and Vavia takes no fee.
If it is met, the seller is paid in stages, production first and the rest
after shipment and confirmation, or after the review window runs out.

Vavia is not a marketplace. There is no catalog or search, and we do not find
buyers for anyone. Sellers bring their own people through their campaign
link. It is not a token presale either; the products are things like hoodies,
books, vinyl, class kits, and harvest boxes.

Our fee is 2 percent of a successful campaign, taken from the seller side.
Buyers pay the listed price and nothing on top.

## How a campaign runs

1. The seller creates it. Variant prices and stock, the soft cap in units
   and funds, the hard cap, deadline, production share, supplier payee, and
   arbiter are locked in. Terms cannot be edited later, and the fee
   recipient is fixed when the contract is deployed, so a seller cannot
   point the fee at themselves.
2. Buyers contribute before the deadline. Money sits in the contract.
   Anyone can cancel for a full refund while the soft cap is still unmet.
3. Deadline passes. Below target, refunds open. At target, production
   release pays the supplier (or seller) their share of the net, plus our
   2 percent. The rest stays locked.
4. The seller posts production updates and private tracking per buyer.
   Buyers confirm receipt, or the remainder releases when the review
   window expires.
5. If something goes wrong, a dispute freezes what is still locked and the
   arbiter named at creation splits it. Buyer shares are claimed pro rata
   by amount paid.

Some bounds are not configurable: production share stays between 10 and 70
percent, so staged release cannot be switched off. Seller, arbiter, and fee
recipient must be different addresses, and none of them can buy into their
own campaign. That stops the obvious games, not alt wallets. One person can
still control several wallets, and we do not claim otherwise.

Delivery cost is not part of the contract. It is either in the seller price
or handled outside Vavia. Tracking is just a status: the seller enters any
carrier name, tracking number, and optional link, shown only to that buyer.
We do not integrate with carriers and hold no shipping money.

## Testnet proof

Contract `CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A` on
Stellar testnet, using the XLM SAC as token.

- Explorer: https://stellar.expert/explorer/testnet/contract/CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A
- Wasm hash: `82d867100ea60eb36b2a74cecbfcc559f39c6e3d1f5d208834f5a3fd5c194bb3`
- Upload: `37ea1dfcf7c0a994e9da63665a7285a4537f1cb99934df53abeadff62ef4c3b4`
- Deploy: `df5539c5ab1db91bdc83ba3599c88e5ffcb76ed13033b4a48e08728703bcd8f2`

Three campaigns were run against it. The first missed its target: one buyer
cancelled early, the other two refunded after the deadline, 3,000,000
stroops back in total, fee zero, contract empty. The second sold four units
across three variants for 5,500,000 stroops; production paid 3,234,000 to
the locked supplier, the 2 percent fee took 110,000, and the remaining 2,156,000
released after tracking and confirmations. The third went to dispute after
production, raised through the MCP tools, and the arbiter split the
remainder. Six negative controls were rejected along the way, including
early production release, variant cap overflow, and cancelling after the
soft cap.

Twenty contract unit tests cover the same ground locally, plus the timing
edges: seller silence, ship timeout, arbiter timeout, and the storage TTL
guarantee.

## Run it

```sh
cargo test -p vavia-preorder
stellar contract build --package vavia-preorder
```

Read the successful proof campaign:

```sh
VAVIA_PREORDER_CONTRACT_ID=CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A \
.venv-demo/bin/python scripts/preorder.py status --id 2 --source <any-funded-testnet-account>
```

Or rerun the whole proof with throwaway accounts:

```sh
.venv-demo/bin/python scripts/preorder_demo.py
```

Website (React, Vite, TypeScript):

```sh
cd web
npm ci
npm run dev
```

The homepage and How it works are public. Dashboards open after Freighter
connects on testnet. Live actions simulate first, pin the testnet
passphrase, and cap the network fee at 1 XLM before the wallet signs.
Campaign and order data come from the backend API. There is no browser
storage fallback; if the backend is not hosted, the site says so instead of
inventing numbers or saving private data locally.

## CLI and MCP

`scripts/preorder.py` is a JSON CLI and an MCP stdio server with 24 campaign
tools, from status and receipts to create, contribute, refund, dispute, and
TTL upkeep. `scripts/preorder_mcp.py` starts the MCP server directly.

Keys come from protected key files or environment variable names, never as
tool arguments, and secrets are never printed. MCP is read and prepare only
by default. Signing needs an explicit opt-in, a campaign allowlist, and
value caps; create, extend-ttl, and resolve each need their own opt-in.

## Accounts and private data

Freighter is the account. Google, X, and Discord can be linked to a wallet
for identity, reputation, notifications, and support, but a social login
never controls funds. OAuth runs on the backend, which is not hosted yet,
so those buttons currently say so plainly. See `docs/auth.md`.

Money, targets, deadlines, and campaign state are public on Stellar. Names,
shipping addresses, phone numbers, and tracking numbers are not. Addresses
are encrypted in the buyer browser for the seller; the server stores
ciphertext it cannot read, and personal data is deleted after delivery and
the dispute window. On-chain there are only hashes. The owner console is
read-only public data and cannot move funds or read buyer details.

## Limits, honestly

- Testnet only. No external audit, not mainnet-ready.
- We provide the contract and tools. We do not run campaigns and are not
  responsible for creators, products, quality, production, shipping, or
  promises made outside Vavia. Join creators you trust or can check.
- Production money already released cannot be pulled back. Staging limits
  seller risk, it does not remove it.
- The arbiter is trusted to split the remainder fairly. Their silence is
  bounded by a timeout that returns the remainder to buyers.
- Refunds are pull claims. Each buyer signs their own claim and pays the
  small network fee, so principal comes back in full minus that fee.
- Only standard SAC-like tokens. Fee-on-transfer, rebasing, pausable, or
  blacklist tokens are not supported.
- Storage rent is a real operating cost. The contract guarantees TTL past
  the longest silent gap, and the CLI has extend-ttl and restore for
  upkeep.

## License

MIT. See `LICENSE`.
