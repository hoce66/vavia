# Working on Vavia

Group preorder escrow on Stellar. Buyers fund a real product together;
money locks in the `vavia-preorder` Soroban contract, refunds in full if
the target fails, and releases in stages if it succeeds. Fee is 2
percent of successful campaigns, paid by the seller. Not a marketplace,
not a token presale.

Testnet proof contract:
`CBHUEQVUBMTWMPFB2RWWVBMPNNP55K6NNRGYQ7E4Q76TCQB4VXBRH6UO` (30 variant combinations). Previous campaigns keep locked funds on CBKE6DH5LCHIHCW7ZIORHEVDDTOFMIBINDAYP2YQPM4EV32G2Y4OCAJ6; older legacy campaigns on
`CD7IMYVQFPSHZHR3URCO6A6GPBB6DZRZA5VVKL6DJO4APVWCSLHMFOLA`; each campaign row
names its contract and chain calls must use that address.

## Layout

- `contracts/vavia-preorder/` Soroban contract and host tests
- `scripts/preorder.py` JSON CLI and MCP server, `preorder_mcp.py` MCP
  entry, `preorder_demo.py` throwaway-account testnet proof
- `server/app.py` off-chain API, `db/schema.sql` production schema
- `web/` React, Vite, TypeScript site; Freighter signing in
  `web/src/lib/stellar.ts`
- `docs/` auth, database, privacy, security, terms, faq, roles

## Build and test

```sh
cargo test -p vavia-preorder
stellar contract build --package vavia-preorder
cd web && npm run build
python3 -m unittest discover -s tests
```

Use `stellar contract build`, not plain cargo for wasm; it applies the
flags and metadata the network expects. Needs Rust 1.84+ and the
`wasm32v1-none` target.

## Rules that matter

- Personal data never goes on-chain, into MCP, analytics, the owner
  console, or public CSV. Hashes only.
- Live signing is Freighter on testnet, simulated before signing. The
  page never sees a private key.
- No browser storage as a data source. Shared data belongs in the
  backend database, roles checked server-side.
- Comments explain why, mainly security reasons. Do not narrate code.
- Security gate before push. A critical or high finding stops it.
