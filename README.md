# OrbitEscrow

Milestone escrow for freelancers and agents on Stellar testnet. A client
locks XLM, the worker delivers a SHA-256 proof hash (never the file
itself), and the client releases. If nothing is delivered by the
deadline, anyone can refund the client. If the client vanishes after
delivery, anyone can auto-release to the worker after the review window.
The contract has no admin and no upgrade path.

## Run the demo (one command)

```sh
./scripts/demo.sh
```

Then open http://127.0.0.1:8765

The script creates a local venv, installs the official `stellar-sdk`,
generates two throwaway testnet accounts in `.demo/` (gitignored),
funds them with Friendbot, and serves the one-screen demo. No wallet,
no mainnet, no real funds.

## Contract

- Network: Stellar testnet
- Contract ID: `CBY5DBYSIM3YPDVFB74H2YKFFXQ5X5KFL6WF4H33B5Z6OINZRLFI7WCK`
- Token: native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Functions: `create`, `deliver`, `release`, `auto_release`, `refund`,
  `get_escrow`, `token`
- Events: `Created`, `Delivered`, `Released`, `Refunded` (typed
  `#[contractevent]`)

Example testnet flow through the demo API, escrow #1, 1 XLM:

- create tx `df3525fbb65efd70d5b800f639897959ccfac74f113f58966ad8c00468c4cbb7`
- deliver tx `8a77cd753fa07f988d757af6a565078a31a894a5966f828758985cf6c4a72b8a`
- release tx `fd4b194d5de81f7823f25549b5173cf7a2d1228548125076254d5830bd593e1f`

Waited-out refund and auto-release, both called by a third party
(neither client nor worker), 0.1 XLM each. Reproduce with
`.venv-demo/bin/python scripts/verify_testnet_paths.py` after running
the demo once:

- refund escrow #2: create
  `1ac7d1fd9ed25a2c52ce724a3419c60942f5f7a5c1c3044a844993cb0d7ab6dc`,
  refund before the deadline rejected, then refund tx
  `19a0d58ef35a35ca8e843df2b363b412091cc19244d72f00d6a7707b8caddedc`,
  final status `Refunded`
- auto-release escrow #3: create
  `94276a0c07adb978e27c3afd3dd34edb3fe461310e7b55eae4e42816deb355d6`,
  deliver `5cf2ea6c08a174d59530f8cfa6317991193cc80f156a2a18f1c6333208954e91`,
  auto-release before the review window rejected, then auto-release tx
  `c07a4fd8309ed15ac82af1d59f64b533f0f4e526dee99cf8a4d923f9f21c018b`,
  final status `Released`

## Tests

```sh
cargo test -p orbit-escrow
```

Seven tests cover invariants I1-I11 from the design notes, including
auth negative controls with per-party `MockAuth` (worker and third
party cannot release, client and third party cannot deliver, no-auth
calls fail), conservation across many escrows, terminal-state locking,
and event publication per transition.

## Honest limits

- Testnet only. Demo keys are throwaway and live in `.demo/`.
- The demo server signs with local demo keys; a production version
  would sign in the user's wallet instead.
- Proof content stays off-chain by design; only its hash is recorded.
- All three exits (client release, waited-out refund, waited-out
  auto-release) are proven on testnet above; nothing here is audited
  or mainnet-ready.
