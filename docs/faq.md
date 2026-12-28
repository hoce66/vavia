# Vavia FAQ

**What does Vavia solve?**
Group preorders run on trust: buyers send money to a seller's personal
account and hope production happens. Vavia locks buyer funds in a
Soroban contract instead. If the minimum target fails, everyone is
refunded in full. If it succeeds, the seller is paid in stages.

**Is Vavia a marketplace?**
No. There is no public catalog, search, ranking, or cross-seller cart.
Sellers bring their own buyers through their own campaign link.

**What does it cost?**
2.5% of a successful campaign, paid by the seller side. Failed
campaigns have zero fee and full principal refunds.

**Who sees my address?**
Only the seller fulfilling your order. Addresses, phone numbers, and
tracking never go on-chain, into MCP, analytics, the owner console,
or public exports. Only fingerprints are committed on-chain.

**What can the owner see?**
Public aggregates only: campaigns, raised, buyers, units, fees,
releases, refunds, dispute queue, contract health. Read-only. The
owner cannot move funds or edit campaigns; there is no admin function.

**What if the seller disappears?**
Funds still locked can be disputed and split by the named arbiter, or
returned by timeout paths. Production funds already released cannot
be clawed back, which is why release is staged.

**How do agents call it?**
`scripts/preorder.py` is a JSON CLI and MCP stdio server with 24
tools. Read-only and prepare tools load no key; a human signs with
their own wallet.
