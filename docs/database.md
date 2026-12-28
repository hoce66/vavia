# Vavia database integration

Funds and campaign rules live in the Stellar contract. The database never
holds buyer money and cannot release, refund, or redirect it.

The backend database is the source for campaign metadata and volume, orders,
notifications, support tickets, encrypted surveys, private tracking, disputes,
and anonymous aggregate proof. There is no local demo dataset and no browser
storage fallback. If the backend is not hosted, the website says so and does
not save campaign or private data in localStorage, sessionStorage, IndexedDB,
or in-memory demo state. The homepage simulator is a calculator only.

Roles are buyer, seller, supplier, arbiter, owner, support, and agent.
Membership is per campaign where the role is campaign-bound.

Address privacy is end-to-end:

- The seller derives an X25519 encryption key in memory from a Freighter
  signature and registers only the public key.
- The buyer browser encrypts the delivery address with ephemeral X25519,
  HKDF-SHA256, and AES-256-GCM for that seller public key.
- The server stores ciphertext only and cannot decrypt it.
- Only the seller browser can decrypt. Buyer, supplier, arbiter, owner,
  support, and agent cannot read the survey from the server.
- Pickup is an alternative to a home address. The buyer receives a pickup
  code, the code is encrypted for the seller, and the server stores only a
  context-bound hash for verification.
- Tracking is private to the buyer and seller. Owner and support cannot read it.
- Address, name, phone, pickup, and tracking rows delete automatically after
  receipt and the dispute window, or after a dispute is resolved.
- Completed campaign proof keeps only anonymous aggregate data: campaign,
  buyer count, units, volume, transaction hashes, and timestamp. It contains
  no address, name, phone, pickup code, or tracking.

A local API service lives in `server/app.py` with wallet challenge login,
role checks, ciphertext-only surveys, private tracking, notifications,
support tickets, dispute retention, aggregate proof, and audit logging.
Point the web app at a hosted API with `VITE_VAVIA_API_URL` and restrict
browser origins with `VAVIA_CORS_ORIGINS`. Hosted production still needs
HTTPS, Postgres row-level-security policies, backups, rate limits, and a
privacy review before mainnet. GitHub Pages is static, so Pages alone is not
a hosted backend.
