# Vavia Privacy

Money and rules are public on Stellar. Personal data is not.

## Public on-chain
Campaign terms hash, variants, prices, targets, raised amounts, buyer
wallet addresses, fees, releases, refunds, dispute status, and fingerprints
of survey, production updates, and shipment.

## Private off-chain
Names, postal addresses, phone numbers, pickup codes, survey contents, and
tracking numbers never go on-chain. They are not in analytics, MCP
responses, the owner console, public logs, or public CSV exports.

The delivery address is encrypted in the buyer browser for the seller only
using ephemeral X25519, HKDF-SHA256, and AES-256-GCM. The seller private
encryption key is derived in memory from a Freighter signature and is never
stored in browser storage or sent to the server. The backend stores
ciphertext only and cannot decrypt it.

Access boundaries:

- Seller: decrypts surveys for their own campaign in the seller browser.
- Buyer: own orders and tracking. The buyer cannot read the encrypted survey
  back from the server.
- Supplier, arbiter, owner, support, and agent: no survey access.
- Owner console: public and anonymous aggregates only, read-only.
- Support: tickets and order status only, no address access.
- Agent/MCP: public status and unsigned transaction preparation only.

Pickup code is available instead of a home address. The code is encrypted
for the seller and the server stores only a context-bound verification hash.

Private rows delete automatically after receipt and the dispute window, or
after dispute resolution. Completed campaign proof retains only anonymous
aggregate data: buyer count, units, volume, transaction hashes, and
timestamp. No address, name, phone, pickup code, or tracking remains in that
proof.

There is no local demo storage. If the backend database is not hosted, the
website displays that status and does not save private data in the browser.
