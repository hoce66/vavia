<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/assets/vavia-logo-dark.png">
    <img src="web/assets/vavia-logo-light.png" alt="Vavia logo: two gold Vs over a road leading into a vault arch with a star" width="420">
  </picture>
</p>

# Vavia, the payment promise that keeps itself even if the other side disappears, for human and agent work on Stellar, with ML-DSA approval on the post-quantum path

Vavia is a Stellar hackathon project about conditional payment for work.
OrbitEscrow is the Soroban contract underneath it. The contract name is
plumbing. Vavia is the promise a person or an agent actually relies on.

The name carries the whole design, so it is worth ten seconds. Via is
the road. Va is the vault at the end of it. Vavia is the road to the
vault. Read the letters again and there are two Vs in the name, one for
each side of the promise, the side that pays and the side that works.
The logo draws the same sentence: two gold Vs stand over a road, and
the road runs into a vault arch with a star inside it, a small nod to
Stellar. Neither party holds the money while the work travels. The
vault does, and the vault only opens on rules the client chose at
creation and the worker accepted on-chain before delivering. That is the philosophy in one breath. Trust should not
depend on the other side still answering messages at the end.

Here is the failure that made us build it. Someone finishes a piece of
work for a client they have never met, sends the file, and then hears
nothing. No reply, no payment, and no platform to complain to, because
avoiding the platform was the point of working directly. Run it the
other way and it breaks just as easily. The client pays first and what
comes back is junk, or nothing at all. For agents there is not even a
person to call when the other side goes quiet. Vavia is for exactly
that gap: a freelancer, a small team, or an agent doing a milestone for
someone outside a shared platform, where the amount is too small for a
platform dispute desk to be worth its fee and large enough that silence
or junk genuinely hurts.

So the money moves first, but not to the worker. The client locks it in
the contract before work starts, against a terms hash, with an arbiter
named at creation. The worker first accepts the recorded terms hash, arbiter, review
window, and amount on-chain, so delivery is impossible under rules
the worker never agreed to. Then the worker delivers by recording the SHA-256 hash of
the result on-chain. The file itself never touches the chain. The
client checks the file against that hash off-chain and releases. If the
client vanishes after delivery, the review window runs out and anyone
can auto-release to the worker, including the worker. If nothing is
delivered by the deadline, anyone can refund the client. A third party
can trigger an exit, but can never redirect a stroop. Every exit pays
only the client or worker recorded at creation. There is no admin and
no upgrade path.

Junk needs its own answer, because a hash proves which file was
delivered, not that the file is good. Inside the review window the
client disputes and payment freezes. Auto-release on a disputed escrow
is rejected by the contract. The arbiter named at creation then splits
the funds. In our proof run that was a full refund for a junk hash, and
in the post-quantum dispute a 25/75 split. If the arbiter goes silent
too, the dispute timeout splits 50/50. Yes, that means ignored junk
still gets half. We chose that over locking an honest worker's money
forever behind one missing person, and we would rather say the cost out
loud than hide it.

Stellar already has rails for agent payments, and they are good at a
different job. x402 exact payments settle per request, immediately.
That is right for an API call. Milestone work finishes later, it can
fail, and somebody has to check the result before money moves. x402 has
no hold, no refund path, and no auto-release, because a per-request
payment does not need them. Vavia is the conditional layer that shape
of work needs: hold, proof hash, release, refund, auto-release,
dispute. We complement x402. We do not implement it, and we do not
claim an integration that is not in this repo. Other agents can call
Vavia through `scripts/vavia.py`, a JSON CLI and MCP stdio server with
nine tools, `vavia_status`, `vavia_create`, `vavia_accept`,
`vavia_deliver`,
`vavia_release`, `vavia_auto_release`, `vavia_refund`, `vavia_dispute`,
and `vavia_resolve`. Signer keys are configured by role in the server
environment and never passed as tool arguments. That surface covers the
classic paths only. The post-quantum paths are proven through the
scripts below, not through CLI or MCP yet.

Last, the approval itself. Classic Stellar accounts still sign with
Ed25519, and SDF is retiring it in stages. Stage 1 is live: contracts
verify ML-DSA through CAP-87. A Vavia escrow can bind the client's
ML-DSA-65 key at creation, with proof of possession, so a junk key is
rejected before money locks. Release and dispute then require the
client's ML-DSA signature, verified on-chain through
`verify_sig_ml_dsa_65`, with no plain release, plain dispute, or
auto-release bypass. If the post-quantum client and the arbiter both
vanish, three windows of silence pay the worker in full, so a lost key
cannot lock funds forever. That also means three windows of silence pay
in full even if the delivery was junk, because nobody was left to
dispute. Precisely: Vavia is post-quantum-ready at the contract layer,
not quantum-proof end to end, because the accounts funding the escrow
are still Ed25519 until SDF stage 2. ML-DSA protects the approval from
forgery. It does not protect a client who loses the key, and in
practice that path suits agents and technical clients more than a
person managing keys by hand.

One direction, stated next to the claim rather than buried below.
Cross-border stablecoin payout is where this is headed, and the first
step is proven on testnet. Because the deployed v2 token is fixed at
construction to the XLM SAC, USDC runs on a second instance of the
identical wasm bound to the testnet USDC SAC. A 0.1 USDC escrow there
created, delivered, and auto-released while the client stayed silent.
No anchor or off-ramp to local currency is claimed. That part remains
unproven direction, and the hashes below say exactly where proof stops.

## How to run

Prerequisites:

- Linux, macOS, or Windows with WSL. The demo scripts are bash and use
  `.venv-demo/bin/...` paths, so plain Windows will not work.
- Python 3.10 or newer (tested on 3.12.3) with the `venv` module. On
  Debian and Ubuntu that is the separate `python3-venv` package.
- Internet access. The first run downloads packages from PyPI, funds
  throwaway accounts with Friendbot, and talks to the Soroban testnet
  RPC. A cold `cargo test` also downloads crates.
- Port 8765 free for the demo page, or set `VAVIA_DEMO_PORT` to a free
  port.
- About 3 GB of free disk if you run both the demo and the tests. The
  venv is roughly 46 MB; the Cargo build directory is the large part.
- Rust and Cargo only for the contract tests (tested with Rust
  1.100.0). `cargo test` needs no Stellar CLI and no wasm target.
  Building the contract wasm additionally needs the Stellar CLI, the
  `wasm32v1-none` target, and Rust 1.84 or newer.

One command first. It creates `.venv-demo`, and the later commands use
it, so they fail on a fresh clone if run before it.

```sh
# 1. Road-to-vault web demo. The first screen walks the promise
#    through proof, silence, refund, and dispute before the proof
#    ledger. Creates the venv, installs the pinned
#    Python stellar-sdk package, generates throwaway testnet
#    accounts (client, worker, arbiter) in .demo/ (gitignored),
#    funds them with Friendbot, and serves the demo.
./scripts/demo.sh
#    Then open http://127.0.0.1:8765
#    If the port is taken: VAVIA_DEMO_PORT=8877 ./scripts/demo.sh
#    If Friendbot rejects a funding request, run the same command again;
#    the saved .demo/ accounts are reused and only missing funding retries.

# 2. Agent flow demo on the same contract (separate terminal).
.venv-demo/bin/python scripts/agent_demo.py

# 3. Agent surface: JSON CLI and MCP stdio server (classic paths).
#    Read an escrow by simulation, no transaction and no signing.
.venv-demo/bin/python scripts/vavia.py status --id 11 --source G...CLIENT
#    Or serve the nine vavia_status..vavia_resolve tools to another
#    agent, with key files configured by role in the environment.
VAVIA_CLIENT_KEY_FILE=client.json \
VAVIA_WORKER_KEY_FILE=worker.json \
VAVIA_ARBITER_KEY_FILE=arbiter.json \
.venv-demo/bin/python scripts/vavia.py mcp

# 4. Post-quantum demo. Pin the signer version we tested.
.venv-demo/bin/pip install "dilithium-py==1.5.1"
.venv-demo/bin/python scripts/pq_demo.py

# 5. Full proof run: every path in one run, 33 transactions.
.venv-demo/bin/python scripts/prove_v2.py

# 6. Contract tests, 20 passing.
cargo test -p orbit-escrow
```

No wallet, no mainnet, no real funds anywhere in the above. The demo
server signs with local throwaway keys; a production version would
sign in the user's wallet.

## Proof on testnet (25 Dec 2026)

- Network: Stellar testnet
- Contract ID: `CADDY3T6FWIMCXCLOC6YUCJS6R2ALRV4MJDJ7LIFZYASCRNQUL7O35U6`
  ([explorer](https://stellar.expert/explorer/testnet/contract/CADDY3T6FWIMCXCLOC6YUCJS6R2ALRV4MJDJ7LIFZYASCRNQUL7O35U6)),
  deploy [`37580a0b...`](https://stellar.expert/explorer/testnet/tx/37580a0b34709057869495d62b99c709cf670d4f955bec0952b573275689e2ec),
  wasm hash `7e55b3c73590b66f591c588f69d49e6e3b8862b03259bbd69b8376313bf452b7`
- Token: native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Functions: `create`, `create_pq`, `accept`, `deliver`, `release`,
  `release_pq`, `dispute`, `dispute_pq`, `escalate_silence`,
  `resolve_dispute`, `claim_dispute_timeout`, `auto_release`,
  `refund`, `get_escrow`, `token`
- Events: `Created`, `Accepted`, `Delivered`, `Disputed`, `Resolved`,
  `Released`, `Refunded` (typed `#[contractevent]`)

One run proves every path, 0.1 XLM per escrow, all 33 transactions
verified successful on Horizon testnet, ledgers 6437530 to 6437607.
Every delivery below was preceded by the worker accepting the
recorded terms hash, arbiter, review window, and amount on-chain.
Key transactions, each linked to the explorer:

- Sybil arbiter closed, escrow #9: deliver before accept rejected,
  accept with the wrong arbiter rejected, sybil resolve before
  accept rejected, then accept [`3662a350...`](https://stellar.expert/explorer/testnet/tx/3662a350dbc1f257541a8116948f30ef9ceb931673b49a6204b1d9762861ddfe), deliver
  [`34155a9e...`](https://stellar.expert/explorer/testnet/tx/34155a9e90f3e342e19e6392413d4a40302d065d2b42626fc393f151017fd400), release [`e00ca437...`](https://stellar.expert/explorer/testnet/tx/e00ca437ec826d1477e54bb0f6915bdef4cd8a6627ef6fe701bd211fc90d6790),
  final status `Released`
- Classic release, escrow #15: create [`abfa7d1e...`](https://stellar.expert/explorer/testnet/tx/abfa7d1ef39e7bb7f08eac5cc609474e558c27a180c8515ec0205b6f6d754395),
  deliver [`363265b6...`](https://stellar.expert/explorer/testnet/tx/363265b62a0367079c1d49acb512fe4d097d6f0f48aeb1b5e83baf32cff93d2a), release [`cb80dc52...`](https://stellar.expert/explorer/testnet/tx/cb80dc523b664212165eb3e1dc49126f34baf5b744095afe98f0bee3369cac2b),
  final status `Released`
- Auto-release, escrow #11, client silent: create
  [`cb0e6eb9...`](https://stellar.expert/explorer/testnet/tx/cb0e6eb970ce05a61f4f8e39a63e0528cb8dcae5c45928598f34bdddbfca785f), deliver [`93d7ffc7...`](https://stellar.expert/explorer/testnet/tx/93d7ffc7b67e35fb832cea85e9a9308068dda7efa1d78eac9703d3ec20a514e0),
  auto-release before the review window rejected, then auto-release
  [`b858f801...`](https://stellar.expert/explorer/testnet/tx/b858f801b9a113db159034681c66f7113f9e4d002adf5822c0989af2df001edd), final status `Released`
- Refund, escrow #10, nothing delivered: create
  [`7a0081ec...`](https://stellar.expert/explorer/testnet/tx/7a0081ec6608f25fa86404a6a5ad5286b3f8c565adb2a9446362b1e18d81ccdf), refund before the deadline rejected,
  then refund [`0ac92ff3...`](https://stellar.expert/explorer/testnet/tx/0ac92ff395a7e6698ab78c6a494d5ee6b7c2c0823f66a17696482abee45c4a83), final status `Refunded`
- Dispute, escrow #12, junk delivery hash: create
  [`eaee4d4b...`](https://stellar.expert/explorer/testnet/tx/eaee4d4b2f4075b257f1da8c270e449b07fd42c6f634a13da4e77594da8f5e0a), deliver [`3553b6db...`](https://stellar.expert/explorer/testnet/tx/3553b6dbcab2814f6eb07e0181805342e5715b896c6ef842c7a8e93dd82d31a9),
  dispute [`4bf88b43...`](https://stellar.expert/explorer/testnet/tx/4bf88b43088f46da1f608534527db40dbb4e2a0abdbd46eb61e1622584dddd58), auto-release on the disputed escrow
  rejected after the review window, arbiter refund
  [`47408803...`](https://stellar.expert/explorer/testnet/tx/47408803afc8730642e58be27abf85ce4cbf46a92fc91efcde0f673214908923), final status `Refunded`
- PQ release, escrow #13: create_pq [`813cc866...`](https://stellar.expert/explorer/testnet/tx/813cc8669d8b3c6c5f34ce1997e3f3664f3a239c61a09dbe31731d011c6f48be), deliver
  [`d23015b8...`](https://stellar.expert/explorer/testnet/tx/d23015b81b594c4613e502c9abc80226f224282356586136206bf30cc9ab76d9), release_pq [`d1d8f61f...`](https://stellar.expert/explorer/testnet/tx/d1d8f61f246865bcbc8e9e6833eea51116511128c152a74d8b5a6f38ac047776), final
  status `Released`. Rejected before it: junk-key create_pq (no proof
  of possession), plain release, plain dispute, an attacker's ML-DSA
  key, a corrupted ML-DSA signature, and auto-release after the
  review window.
- PQ dispute and split, escrow #16, junk delivery hash: create_pq
  [`0346c7aa...`](https://stellar.expert/explorer/testnet/tx/0346c7aabaf9b6b4d6d51b5575c0253a034b6f5401219b260e90da8892413930), deliver [`ff825759...`](https://stellar.expert/explorer/testnet/tx/ff82575903874ae57c8429be8673aeae10927725ae74de1bf684324d1b984061),
  dispute_pq [`605ff0fb...`](https://stellar.expert/explorer/testnet/tx/605ff0fba2dc85ee6a3e0a15900a4a307d8fb01dcfe4ed1012c7a52be4cb6887), arbiter split 25/75
  [`dd47e50f...`](https://stellar.expert/explorer/testnet/tx/dd47e50f44d227979c7c2096c865c6095a3b8c4d7d377fbded2766971c00bd36), final status `Split`
- PQ silence, escrow #14, client and arbiter both silent: create_pq
  [`f1e96bc2...`](https://stellar.expert/explorer/testnet/tx/f1e96bc2beb113bee22f828501696ea2fa687b0eda0f657c4dae605b836b3750), deliver [`8f5181d2...`](https://stellar.expert/explorer/testnet/tx/8f5181d2a9247b1cae8ce5a66053eebce60b298bf393a7f26cd05e7133310a81),
  escalate_silence [`1feffb3f...`](https://stellar.expert/explorer/testnet/tx/1feffb3fcc4c1173b81b5ab916a7386a8815137b9269f5483c8e823d6d4eabed), early timeout
  claim rejected, then timeout claim [`11f24d00...`](https://stellar.expert/explorer/testnet/tx/11f24d00ae1dd388879c0caefb9b77f6d03ab0a9c3b02ae8a700ab20151e6e45),
  final status `Released`

The signed ML-DSA message (v2) binds the context string, network id,
contract, escrow id, client, worker, arbiter, token, amount, deadline,
review window, terms hash, delivery hash, and key hash, so a public
on-chain signature cannot be replayed onto another deployment, escrow,
or delivery. The context strings (`keptly-pop-v2`, `keptly-release-v2`,
`keptly-dispute-v2`) keep the project's earlier working name on purpose.
They are part of the signed message the deployed contract verifies, so
renaming them would invalidate the testnet proof above. They are a
protocol constant, not the product name. One honest gap sits next to
that binding: the proof-of-possession nonce is chosen by the client and
is not consumed by the contract, so a public proof-of-possession
signature could be replayed for a second identical `create_pq` while
its deadline is still in the future, by someone who can already pass
the client's classic auth. Consuming that nonce is on our list, and it
is stated here rather than discovered later.

The agent flow demo runs on the same contract with two throwaway
wallets driven by one orchestrator and the worker step in a subprocess.
That proves the contract flow, not two fully independent agents.
Release escrow #18 [`49397cb6...`](https://stellar.expert/explorer/testnet/tx/49397cb69c7d4d13bbd25c1aa166d2efac97e71e2a0c2763e2483ef39482ca7d) came after the client agent
rejected a tampered file by hash mismatch and verified the real one.
Auto-release escrow #19 [`f94fe48b...`](https://stellar.expert/explorer/testnet/tx/f94fe48b00490d5351d471631b70a38d4a666ca3f24fdb4da09b4b73c4ed4f0a) paid the worker when
the client stayed silent. Post-quantum demo escrow #20 released
through release_pq [`d22a7d4d...`](https://stellar.expert/explorer/testnet/tx/d22a7d4df8b22be8aeb0a135df4d7bc0e1a649c37e393b88d838ed798d582e0b), with junk-key,
plain-release, plain-dispute, wrong-key, corrupted-signature, and
auto-release negative controls all rejected first.

CLI and MCP proof, escrow #17, 0.1 XLM on the same contract, driven
through the agent surface alone: create
[`d2ecb4c4...`](https://stellar.expert/explorer/testnet/tx/d2ecb4c47c5461d7c824229a4a9840c32f2c212c74d5bd08ae61d9f12c1c377a),
accept [`ce68a214...`](https://stellar.expert/explorer/testnet/tx/ce68a214c33492d810cf7a838ab97d262c0ec7bebe060528d0789389ba252178),
deliver [`0bb1757c...`](https://stellar.expert/explorer/testnet/tx/0bb1757cacf35c2c4d9b13c451594a209e5f226307d2161217e990e5f9c87991),
release [`d8dfb497...`](https://stellar.expert/explorer/testnet/tx/d8dfb49774755c28ffae1beff1a61e4062318a0d5f36a1d74f5ce72e0cf0b267),
final status `Released`. The MCP server was then exercised over stdio
with initialize, tools/list showing nine tools, and a tools/call
reading escrow #17 back as `Released`. The transactions are CLI
transactions and the MCP call was a read, so no separate MCP
transaction hash is claimed. The surface covers the classic paths
only, and role keys in its environment are a convenience for one
operator, not a security boundary between callers. Do not expose it
to callers you do not trust with every configured role.

USDC proof, testnet. The contract token is fixed at construction, so
USDC runs on a second instance of the identical wasm (same wasm hash
as above), bound to the testnet USDC SAC
`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`. USDC
instance: `CATCTCT3XV6UUVHQYXHFJXSA5WEOURZKR7UR4S2PH37ZQDVXNTMJSPIK`,
deploy [`4120a168...`](https://stellar.expert/explorer/testnet/tx/4120a1687182520a90fde5e093c8c415bc5a4522348ab425b98d47f55c893be2).
One full path at 0.1 USDC, escrow #1 on that instance, client silent
after delivery: create [`5d690721...`](https://stellar.expert/explorer/testnet/tx/5d690721b3d1e5f174dfbb816d959928a3845ac98a2f90baee736fc0dc11ae56),
accept [`436822b6...`](https://stellar.expert/explorer/testnet/tx/436822b6aedf3a3c189413b57332fb673b2af5893e0702e3dd41877eeb0cce12),
deliver [`709d33cd...`](https://stellar.expert/explorer/testnet/tx/709d33cd4b2fd326e21ba8ec12388973c5f7a773a193f710e263df1f6fd6fb58),
auto-release [`2a37e2b2...`](https://stellar.expert/explorer/testnet/tx/2a37e2b2860b83bd8c9cf25ed09a8e450688bfaa56232e313029355b24d1b422),
final status `Released`. This is Circle testnet USDC bought on the
testnet DEX, so it proves the escrow path in a stablecoin on testnet.
It does not prove mainnet liquidity, an anchor, or an off-ramp to
local currency.

## Tests

`cargo test -p orbit-escrow` passes 20 of 20. The tests cover
invariants I1-I11, the dispute freeze, arbiter split, dispute timeout
50/50, late-dispute rejection, arbiter-only resolution,
proof-of-possession with junk key and wrong nonce rejected, hybrid
ML-DSA-65 release with plain and auto bypass rejection, wrong-key and
corrupted-signature controls, cross-escrow and cross-context replay
rejection, PQ dispute refunding a junk delivery, silence escalation
paying the worker, a returning client converting a silence dispute,
and PQ functions rejected on classic escrows. ML-DSA signing in tests
uses the RustCrypto `ml-dsa` crate as a dev-dependency with
deterministic seeds.

## Market fit, money model, and who arbitrates

These are roadmap answers, not current facts, and they belong in the
open. There are no real users yet and no traction is claimed. The
contract today has no admin and takes no fee, which also means nothing
pays an arbiter or a keeper. The money model we would test after the
hackathon is an optional protocol fee on release, or paid arbiter and
keeper services around a free contract. Neither exists yet.

Who arbitrates is the honest weak point. Today the client names the
arbiter at creation and the worker binds that exact arbiter, terms
hash, review window, and amount on-chain in `accept` before delivery
is possible, so a sybil arbiter can never resolve an escrow the
worker did not agree to. The arbiter is still trusted to split
honestly, with the 50/50 timeout bounding a vanished arbiter. There
is no arbiter market, no reputation system, no bond, and no payment
incentive yet. The review window can be as short as one second, so a
worker should read `get_escrow` and verify the arbiter before
accepting anything. Building an arbiter market, with anchor and
off-ramp after the proven testnet USDC escrow, a hardened and
published MCP surface including PQ tools, and an external audit before
any mainnet deployment, is the roadmap. CAP-84 muxed contract
addresses (the W form) belong on that roadmap list only. A W address
is not a Vavia payment path today, tokens sent to the W form land in
the contract pool rather than funding an escrow and cannot be swept,
and we do not claim W address support. Using CAP-84 would need a new
contract function that accepts a `MuxedAddress`, plus its own audit.

## Honest limits

- Testnet only, not externally audited, not mainnet-ready. Vavia is
  not a financial, legal, or escrow service, and nothing here is
  financial or legal advice. Do not use this code with real funds.
- Demo keys are throwaway and live in `.demo/`; the demo server signs
  with local demo keys. A production version would sign in the user's
  wallet.
- The delivery hash is a commitment to a file, not proof the work is
  good or matches the terms. The client verifies the file off-chain;
  in a dispute the arbiter judges the off-chain evidence. The contract
  enforces the money rules. It cannot judge quality. Only the hash is
  on-chain, but the client and worker addresses are publicly linked
  there, so the relationship itself is not private.
- The arbiter is trusted to split honestly and can award either side
  everything. The timeout split bounds the damage when the arbiter
  vanishes; it does not remove the trust. Choose an arbiter both sides
  accept before funding.
- Post-quantum scope, stated plainly: ML-DSA protects the release and
  dispute approvals on PQ escrows, together with classic auth. The
  classic account keys that fund and receive escrows are still Ed25519
  until SDF stage 2 ships, so Vavia is post-quantum-ready at the
  contract layer, not quantum-proof end to end. The demo signer,
  dilithium-py, is an educational implementation by its authors'
  description, not constant-time, and not suitable for production key
  handling. It signs testnet demos only.
- The proof-of-possession nonce is not consumed by the contract, as
  noted in the proof section. A leaked or public proof-of-possession
  signature can be replayed for an identical `create_pq` before its
  deadline by someone who can already pass the client's classic auth.
  Approval signatures likewise carry no expiry of their own. Treat a
  signed approval as live while the escrow status allows it.
- The contract assumes a trusted token. The proven deployments use
  classic accounts with the native XLM SAC, and testnet USDC on the
  second identical-wasm instance
  `CATCTCT3XV6UUVHQYXHFJXSA5WEOURZKR7UR4S2PH37ZQDVXNTMJSPIK`, needed
  because the v2 token is fixed at construction to the XLM SAC. A
  fee-on-transfer token could underpay while the status turns
  terminal, and tokens sent directly to the contract, including to a
  CAP-84 W form, cannot be swept. Anchor, off-ramp to local currency,
  and mainnet stablecoin liquidity remain unproven direction.
- CAP-84 W addresses are not a payment path. Do not pay a Vavia escrow
  to a W form address. The contract functions take plain `Address`
  parties, and tokens sent directly to the W form land in the
  contract pool with no sweep, not in an escrow. CAP-84 support is
  roadmap only and is not claimed.
- The agent surface is pinned to the testnet passphrase, so its
  transactions cannot settle on mainnet. Its RPC URL and contract ID
  can still be overridden by the operator, and its role keys are not
  isolated from each other. One trusted operator, one machine, is the
  model it was built for.
- No admin also means no rescue. Nobody can recover funds sent to the
  contract by mistake, or fix a wrong token choice after deployment.
- Deadlines are capped at 60 days and review windows at 30 days, but a
  full lifecycle can run far longer than one storage TTL. Entries
  extend their TTL on every transition and on `get_escrow`, and an
  archived entry can be restored by anyone, so funds are not lost to
  archival. There is no keeper service and no restore path in the CLI
  or MCP surface yet, so a long escrow needs a manual touch roughly
  once a month to stay live without a restore.

## License and credits

This repository is MIT licensed; see `LICENSE`. Direct dependencies,
with their licenses: `soroban-sdk` 30.1.0 (Apache-2.0) for the
contract, the Python `stellar-sdk` package 17.0.2 (Apache-2.0) for
the demos, and `dilithium-py` 1.5.1 (MIT or Apache-2.0) as the
testnet demo ML-DSA signer. The workspace layout and `AGENTS.md`
started from the standard Soroban scaffold.
