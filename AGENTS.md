# Agent instructions

This is a Stellar smart-contract workspace (Soroban). Each contract is a workspace member under `contracts/<name>/`.

## Layout

- `Cargo.toml`: workspace root; contract crates inherit `soroban-sdk` from here
- `contracts/<name>/src/lib.rs`: contract implementation (`#![no_std]`)
- `contracts/<name>/src/test.rs`: host-side unit tests

## Build

From the workspace root:

```sh
stellar contract build
```

That compiles every `cdylib` member to WASM. Artifacts land in `target/wasm32v1-none/release/*.wasm`. Build one crate with `stellar contract build --package <name>`.

Do not substitute this with `cargo build --target wasm32v1-none`. `stellar contract build` applies the flags and metadata the network expects.

The `wasm32v1-none` Rust target must be installed (`rustup target add wasm32v1-none`). Rust 1.84 or newer is required for that target. Rust 1.82 and 1.83 cannot build contracts.

## Test

Host tests run with the normal Cargo test harness (not on-chain):

```sh
cargo test
```

A single crate: `cargo test -p <name>`.

## Deploy and invoke

On testnet, after a successful build:

```sh
stellar contract deploy \
  --wasm target/wasm32v1-none/release/<name>.wasm \
  --source-account <identity> \
  --network testnet \
  --alias <alias>

stellar contract invoke \
  --id <alias> \
  --network testnet \
  --source-account <identity> \
  -- get_escrow --escrow_id 1
```

The product is Vavia: group preorder escrow on Stellar for real products. Creators, communities, small brands, indie authors, bands, classes, and co-ops set a minimum target, maximum cap, price, and deadline. Buyer funds lock in the `vavia-preorder` Soroban contract, refund in full if the target fails, and release in stages for production and delivery if it succeeds. Vavia charges 2.5 percent of successful campaigns, paid by the seller; failed campaigns have zero fee. It is not freelance escrow, not streamer-only, and not a token presale.

The current contract crate is `contracts/vavia-preorder`. Testnet proof contract: `CBOCI2GLXU7HOAK4JBYYBSKCGDQBQEG4Z7L4NZM2HUMUVFG3QK756C2A`. The CLI and MCP surface is `scripts/preorder.py`, with `scripts/preorder_mcp.py` as the MCP entry point and `scripts/preorder_demo.py` for the throwaway-account testnet proof. Old freelance escrow code was removed so the repo tells one product story.

The website is a React + Vite + TypeScript app in `web/` (pages in `web/src/pages`, Stellar/Freighter in `web/src/lib/stellar.ts`). Demo data is labeled; live signing is Freighter on Stellar Testnet only, simulated before signing. Personal data never goes on-chain, into MCP, analytics, owner console, or public CSV. Security is the first gate: a critical finding stops a push.

## Further reading

- https://developers.stellar.org/docs/build/smart-contracts/overview
- https://github.com/stellar/soroban-examples

Build roles and phase order live in `docs/roles.md`: designer, creative, builder, QA validator, then independent security gate with veto before push.
