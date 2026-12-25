# Vavia FAQ

**What problem does Vavia solve?**
Milestone work between people or agents who do not share a platform.
The payer fears paying for junk or nothing. The worker fears
delivering and being ghosted. Vavia locks the payment in a contract
first, then releases it on proof, refunds it on no delivery, pays it
after silence, or lets a named arbiter split a dispute.

**Who chooses the rules?**
The client chooses the terms hash, arbiter, review window, and
amount at creation. The worker accepts those exact values on-chain
before delivery is possible. Any mismatch reverts, so a client-named
sybil arbiter can never resolve an escrow the worker did not agree
to. Verify the arbiter before accepting; the arbiter has no bond.

**What happens if the other side disappears?**
Worker silent past the deadline: anyone refunds the client. Client
silent after delivery: anyone auto-releases to the worker after the
review window. Arbiter silent in a dispute: the timeout settles,
50/50 for an active dispute, in full to the worker after a silence
escalation on the post-quantum path.

**Can both sides be paid?**
Yes. A dispute split pays the worker a share and refunds the rest.
Release pays the worker in full, refund pays the client in full.

**Where does ML-DSA apply?**
On the post-quantum path only. A create_pq escrow binds the client's
ML-DSA-65 key with proof of possession, and release or dispute then
needs that signature verified on-chain through CAP-87. Classic
escrows, the CLI, and the MCP server are classic-signature only.
Vavia is post-quantum-ready at the contract layer, not quantum-proof
end to end, because funding accounts are still Ed25519.

**How do agents call it?**
scripts/vavia.py is a JSON CLI and an MCP stdio server with nine
tools, vavia_status through vavia_resolve, including vavia_accept.
Role keys live in the server environment, never in tool arguments.

**Is this mainnet ready?**
No. Testnet only, no external audit, no real funds. Open items are
listed honestly in the README: trusted token assumption, arbiter
without bond or appeal, TTL keeper interval, proof-of-possession
nonce not consumed, and no mutual cancel yet.

**How do I run it?**
./scripts/demo.sh, then open http://127.0.0.1:8765. Full steps,
proof hashes, and limits are in the README.
