> HISTORICAL NOTE, superseded. This Day 3 log from 22 Dec 2026 records an early OrbitEscrow deployment and test counts. It is kept as history only and does not describe the current Vavia v2 contract, proof, or demo. See README.md for the current state.

# OrbitEscrow Day 3 evidence (22 Dec 2026, Stellar testnet only)

Waited-out refund and auto-release, both signed by a fresh third-party
account (neither client nor worker), proving both exits are
permissionless. Script: `scripts/verify_testnet_paths.py`, 0.1 XLM
per escrow, contract
CBY5DBYSIM3YPDVFB74H2YKFFXQ5X5KFL6WF4H33B5Z6OINZRLFI7WCK.

- Refund escrow #2: create
  1ac7d1fd9ed25a2c52ce724a3419c60942f5f7a5c1c3044a844993cb0d7ab6dc
  (30s deadline, no delivery). Refund before the deadline rejected at
  simulation. After waiting past the deadline, refund tx
  19a0d58ef35a35ca8e843df2b363b412091cc19244d72f00d6a7707b8caddedc,
  get_escrow read back Refunded.
- Auto-release escrow #3: create
  94276a0c07adb978e27c3afd3dd34edb3fe461310e7b55eae4e42816deb355d6
  (20s review window), deliver
  5cf2ea6c08a174d59530f8cfa6317991193cc80f156a2a18f1c6333208954e91.
  Auto-release before the review window rejected at simulation. After
  waiting past it, auto-release tx
  c07a4fd8309ed15ac82af1d59f64b533f0f4e526dee99cf8a4d923f9f21c018b,
  get_escrow read back Released.
- Third-party caller:
  GBBK6BLM42ZQWFKQ4LRLAUFJNPRPTD46JF4Q4HKCW7NWHFTZNT6V52NC

All three exits are now proven on testnet: client release (Day 2,
escrow #1), waited-out refund, waited-out auto-release. Remaining
before submission: public repo, DoraHacks registration and submit
(explicit user gate), optional demo video.
