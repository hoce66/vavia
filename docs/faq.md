# Vavia FAQ

**What does Vavia solve?**
Group preorders run on trust: buyers send money to a seller's personal
account and hope production happens. Vavia locks buyer funds in a
Soroban contract instead. If the minimum target fails, everyone is
refunded in full. If it succeeds, the seller is paid in stages.

**Is Vavia a marketplace?**
No. There is no public catalog, search, ranking, or cross-seller cart.
Sellers bring their own buyers through their own campaign link.

**Does Vavia vouch for creators?**
No. Vavia provides the contract and tools. Creators run their own
campaigns and remain responsible for the product, quality,
production, shipping, and anything they promise outside Vavia. Join
only if you trust the creator, know them beyond the campaign page,
or have checked a solid public track record on their social
channels. Once production money is released, the contract cannot
pull it back.

**What does it cost?**
2% of a successful campaign, paid by the seller side. Failed
campaigns have zero fee and full principal refunds.

**How does shipping work?**
The seller sets one flat shipping price for everyone, or switches
shipping off for digital goods. Buyers can mix sizes and colors in
one cart order, and flat shipping is charged once for that order,
never per item. The buyer sees it in the total before signing, with
no zone to choose.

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
