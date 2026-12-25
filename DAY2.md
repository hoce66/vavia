> HISTORICAL NOTE, superseded. This Day 2 log from 22 Dec 2026 records an early OrbitEscrow deployment and test counts. It is kept as history only and does not describe the current Vavia v2 contract, proof, or demo. See README.md for the current state.

# OrbitEscrow Day 2 evidence (22 Dec 2026, Stellar testnet only)

- Auth negative controls added with per-party MockAuth: worker/third
  party/no-auth cannot release (I1), client/third party/no-auth cannot
  deliver (I2). Positive controls still pass.
- Invariants I1-I11 covered by 7 tests: cargo test -p orbit-escrow,
  7 passed, 0 failed. Includes conservation across 3 escrows (I6),
  record immutability (I5), exact pull (I7), terminal locking (I4/I10),
  auto-release boundary (I11), event per transition.
- Events migrated from deprecated publish to typed #[contractevent]:
  Created, Delivered, Released, Refunded. No warnings.
- Wasm rebuilt: 8228 bytes, hash
  927aa198a7daf59797adfd49f5593c6e08476362d8efe18cc123908f09cc9818.
- Redeployed on testnet so the demo contract matches current code:
  contract CBY5DBYSIM3YPDVFB74H2YKFFXQ5X5KFL6WF4H33B5Z6OINZRLFI7WCK
  upload tx 650636d7538eb583550d051923bff8f5e894ae7c129c12928dc894fbd297a461
  deploy tx 3aa8640c810bbf59f6cb2a78e145ec0f9aee4ddbe338fba17ba022e77f4671cf
- One-screen bright demo in web/index.html, served by
  scripts/demo_server.py. One command: ./scripts/demo.sh
  (venv + stellar-sdk + Friendbot demo accounts in .demo/, gitignored).
  Verified from a clean .venv-demo: /api/state answered with the new
  contract ID. Friendbot needs a non-urllib User-Agent (403 otherwise);
  fixed in demo_server.py.
- Full flow through the demo API on the new contract, escrow #1, 1 XLM:
  create df3525fbb65efd70d5b800f639897959ccfac74f113f58966ad8c00468c4cbb7
  deliver 8a77cd753fa07f988d757af6a565078a31a894a5966f828758985cf6c4a72b8a
  release fd4b194d5de81f7823f25549b5173cf7a2d1228548125076254d5830bd593e1f
  get_escrow read back Released with delivery hash recorded.
- Screenshot checked visually: bright, readable, contract/client shown.
- Not done: waited-out testnet refund/auto-release tx, public repo,
  DoraHacks registration/submission, KYC rules confirmation.
