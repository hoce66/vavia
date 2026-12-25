# Agent instructions

This is a Stellar smart-contract workspace (Soroban). Each contract is a workspace member under `contracts/<name>/`.

## Layout

- `Cargo.toml` — workspace root; contract crates inherit `soroban-sdk` from here
- `contracts/<name>/src/lib.rs` — contract implementation (`#![no_std]`)
- `contracts/<name>/src/test.rs` — host-side unit tests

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

The product is Vavia: the payment promise that keeps itself even if
the other side disappears, for human and agent work on Stellar,
with ML-DSA approval on the post-quantum path. Via plus Va (vault), the road to the vault, two
Vs for the two sides. The contract crate in this repo keeps the
technical name `orbit-escrow` (contract type `OrbitEscrow`); renaming
the crate, folder, or contract type is not a product rename and would
break deployment references and proof history.

The agent surface is `scripts/vavia.py` (JSON CLI and MCP stdio
server, tools `vavia_*`, env `VAVIA_*`). ML-DSA helpers live in
`scripts/vavia_pq.py`. The context strings `keptly-pop-v2`,
`keptly-release-v2`, and `keptly-dispute-v2` in the contract and in
`vavia_pq.py` are legacy working-name bytes inside the signed ML-DSA
message of the deployed contract: do not rename them without a
redeploy and fresh proof.

Its functions are `create`, `create_pq`, `accept`, `deliver`, `release`,
`release_pq`, `dispute`, `dispute_pq`, `escalate_silence`,
`resolve_dispute`, `claim_dispute_timeout`, `auto_release`, `refund`,
`get_escrow`, and `token`. `stellar contract invoke --id <id> -- -h`
prints the generated CLI for the deployed contract. See `README.md`
for the current testnet deployment and proof hashes.

## Further reading

- https://developers.stellar.org/docs/build/smart-contracts/overview
- https://github.com/stellar/soroban-examples
