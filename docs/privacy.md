# Vavia Privacy

Money and rules are public on Stellar. Personal data is not.

## Public on-chain
Campaign terms hash, variants, prices, targets, raised amounts, buyer
wallet addresses, fees, releases, refunds, dispute status, and
fingerprints (hashes) of the address survey, production updates, and
shipment. Anyone can read these on the Stellar ledger.

## Private off-chain
Names, postal addresses, phone numbers, survey contents, and tracking
numbers never go on-chain. They are not in analytics, MCP responses,
the owner console, public logs, or public CSV exports.

Access boundaries:
- Seller: only the surveys needed to fulfill their own campaign.
- Buyer: only their own receipt and tracking.
- Owner console: public aggregates only, read-only. The owner cannot
  move funds, edit campaigns, or read personal data.
- Agent/MCP: public status and unsigned transaction preparation only.

## Production requirements
A production deployment must encrypt personal data in transit (TLS)
and at rest, restrict access per seller and buyer, log access without
logging contents, retain survey and tracking data only until
fulfillment plus a short dispute window, then delete it. Only the
fingerprint stays on-chain.

## This demo
The website demo keeps survey input in the browser tab only. It sends
nothing, stores nothing on a server, and is labeled as a demo. Live
wallet actions sign Stellar testnet transactions with Freighter; the
page never sees a private key.
