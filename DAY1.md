> HISTORICAL NOTE, superseded. This Day 1 log from 22 Dec 2026 records an early OrbitEscrow deployment and test counts. It is kept as history only and does not describe the current Vavia v2 contract, proof, or demo. See README.md for the current state.

# OrbitEscrow Day 1 evidence (22 Dec 2026, Stellar testnet only)

- Stellar CLI 30.1.0 installed from official stellar/stellar-cli release via its install script (--user, read before running).
- Rust 1.100.0, wasm32v1-none target installed, soroban-sdk 30.
- Contract: create / deliver / release / auto_release / refund / get_escrow / token. No admin.
- cargo test: 4 passed (happy path, refund timing, auto-release window, invalid inputs).
- Wasm: 7638 bytes, hash 2e26ec95f6c822f4e73c68c68a6142653fc7533bfe4bb8c5c58627cc0f7bd84c.
- Native XLM SAC (testnet): CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
- Contract ID: CDNOCKTEBYPNBC6GS6GVABF5EVAQFOGFY32AXSJYUBRKF5JCWNJ6RKWM
- Upload tx: 5147b79ecda424c4947e4ce06cf43eb4231099c600d691db1eec8cce44ade46e
- Deploy tx: e09320f71c87149bb0b83caf3d83c281d17c5ca0cfc96771dba35f5a391e88e3
- Client (testnet): GBBC3SVDGBKBGSO2J2NXFJ3CBHHEM2WEBYEA7FSNGRRRU2QNZI2P3V7S
- Worker (testnet): GCMENPOAAMEW24B3NDO5LER4SLU2OAJBH6EEVWUGKAZHLDPSYVB23AIP
- Escrow #1 create 1 XLM tx: e8f7f42266362a22d47de02f39256d34fbcc9a20f34f49b09189c8e004ef4911
- Deliver tx: 8d13dd9059c536391e37d3696b66a1e88136cba99935388db75b122a9ff4d345
- Release tx: 9b9b2dbc8e1fd1162826bf97a7adab7e09242c9b5d06dff5f7c5758c82df748a
- Note: Stellar CLI could not reach testnet RPC through this machine egress proxy (client error Connect) while curl RPC getHealth was healthy; deploy/invoke used the official Python stellar-sdk 17.0.2 over the same RPC. CLI was used for scaffold, build, and identity generation.
- Not done yet: one-screen web UI, one-command demo, full I1-I11 auth-negative tests, public repo, registration, submission.
