# Vavia Terms of Use (testnet)

Vavia is a Stellar hackathon project running on Stellar testnet only.
It is not a financial, legal, or escrow service, it holds no real
funds, and it must not be used with real money.

By running the demo, the CLI, or the MCP server you agree that:

1. Every account, token, and transaction is testnet. Testnet assets
   have no monetary value and can be reset by the network.
2. The client chooses the terms hash, arbiter, review window, and
   amount at creation. The worker accepts those exact values
   on-chain before delivery is possible. Read the full escrow record
   and pin the contract ID and token before accepting.
3. The arbiter named in the record can split a disputed escrow,
   including paying both sides. The arbiter has no bond or appeal
   process in this version. Only accept an arbiter you trust.
4. ML-DSA protects the approval on the post-quantum path only.
   Classic escrows, the CLI, and the MCP server use classic Stellar
   account signatures.
5. The software is provided as-is under the MIT license, without
   warranty. Known limits are listed in the README honest-limits
   section and are part of these terms.
6. Do not expose the demo server or the MCP server to callers you do
   not trust with every configured role key. Role keys are one
   operator's convenience, not a security boundary.
