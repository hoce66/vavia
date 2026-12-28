# Vavia database integration

Funds and campaign rules live in the Stellar contract. The database never
holds buyer money and cannot release, refund, or redirect it.

Off-chain data lives in Postgres (`db/schema.sql`):

- Roles: buyer, seller, supplier, arbiter, owner, support, agent.
  Membership is per campaign where the role is campaign-bound.
- Campaign metadata: title, description, image, terms hash. Price, target,
  deadline, fee, and payout rules stay on-chain and immutable.
- Address survey: encrypted ciphertext with a per-order data key wrapped by
  KMS. Plaintext is shown only to the seller or supplier fulfilling that
  order, access is audit-logged, and rows carry a delete-after date.
- Tracking: carrier name is plain, tracking number is encrypted, the public
  chain record carries only a salted shipment hash and status.
- Notifications: funded, failed, production released, shipped, delivered,
  dispute, refund ready, support reply.
- Customer support: tickets and messages linked to campaign and order.
  Support sees order status by default. Survey access needs logged buyer
  consent. Support cannot move funds.
- Owner: public aggregates only. No survey, tracking, or phone rows.
- Agent and MCP: public data and prepare-only actions by default. No private
  rows, no private keys in tool arguments.

Hosted deployment still needs the API service, KMS, row-level-security
policies, backups, and a privacy review before mainnet. The GitHub Pages
site is static and stores demo data only in the browser tab.
