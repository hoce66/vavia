# Sign up and login

Freighter is the Vavia account. Connecting and signing with the Stellar wallet
is required for dashboards and every fund action: joining, creating, refunding,
releasing, confirming, and disputing.

Google, X / Twitter, and Discord can be linked to that wallet for identity,
creator reputation, notifications, and customer support. A social account never
controls funds and cannot replace wallet signing.

OAuth runs on the hosted backend. The static GitHub Pages page cannot hold
client secrets. Production needs these backend environment variables for each
provider that is enabled:

- `VAVIA_GOOGLE_CLIENT_ID`, `VAVIA_GOOGLE_CLIENT_SECRET`, `VAVIA_GOOGLE_REDIRECT_URI`
- `VAVIA_X_CLIENT_ID`, `VAVIA_X_CLIENT_SECRET`, `VAVIA_X_REDIRECT_URI`
- `VAVIA_DISCORD_CLIENT_ID`, `VAVIA_DISCORD_CLIENT_SECRET`, `VAVIA_DISCORD_REDIRECT_URI`

Redirect URIs point to `/auth/oauth/<provider>/callback` on the hosted API.
Until those credentials and the backend are hosted, the buttons say so plainly
instead of pretending social login is live. X uses PKCE. OAuth state is
single-use and expires after ten minutes. Linking requires an existing
Freighter backend session, so a social profile cannot be attached to somebody
else's wallet by guessing an address.

Anti-impersonation: campaign pages show a verified identity badge only when
the seller wallet has a linked Google, X, or Discord account, with the
official username from that provider. Sellers submit the official bio or
post URL containing the campaign link at registration; its status starts
pending and becomes confirmed only after a check, never by seller claim.
