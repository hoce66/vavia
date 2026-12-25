# Vavia Privacy

Vavia collects no personal data. There are no accounts, no analytics,
no tracking, and no server operated by the project.

What is public by design: every escrow record, terms hash, delivery
hash, amount, party address, and transaction is written to the
Stellar testnet ledger and visible to anyone. Hashes hide file
contents, not the fact that an escrow exists.

What stays on your machine: demo and agent keys are generated
locally in gitignored folders with owner-only permissions and are
never transmitted by the software. The demo server binds to
localhost. The MCP server speaks over stdio to the agent that
launched it.

Third parties you contact when running it: the Stellar testnet RPC
and Horizon endpoints, Friendbot for testnet funding, and the CDN
that serves the web page libraries. Their own policies apply to
those requests.
