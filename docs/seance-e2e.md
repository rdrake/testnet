# Seance end-to-end against the testnet

Seance (evilnet/seance) runs in a browser and speaks IRC over a WebSocket.
What the testnet gives it:

- **IRC**: `wss://localhost:8443` (TLS, self-signed: start the browser with
  `ignoreHTTPSErrors` or accept the certificate once at
  `https://localhost:8443`), or `ws://localhost:8067` (plain).
- **Passkey sign-in** (Seance's `config.json` `auth` block, SASL
  OAUTHBEARER): Keycloak at `http://localhost:8080`, realm `testnet`, public
  client `seance-web` (Authorization Code + PKCE; redirect, post-logout and
  web origins `http://localhost:8000`, `http://127.0.0.1:8000`, override with
  `SEANCE_ORIGINS`; 5-minute access tokens). Passkeys are on in the realm's
  WebAuthn Passwordless policy. The ircd's `Keycloak {}` block has
  `insecure_token_validation = yes`, so it does not check the token's
  issuer or client: a run exercises the flow, not that policy.

Seance's `public/config.json` for it (serve `public/` on port 8000):

```json
{
  "appName": "Seance (testnet)",
  "features": {"signIn": true, "editNetworks": false},
  "defaultNetwork": {"name": "Testnet", "host": "localhost", "port": 8443, "tls": true, "channels": ["#seance"]},
  "auth": {"issuer": "http://localhost:8080/realms/testnet", "clientId": "seance-web"}
}
```

Seance sends the token only to `defaultNetwork` (host, port and TLS), so
the passkey path needs the TLS port. `features.signIn` with `editNetworks:
false` gives the sign-in panel and the Account page with Sign out; without
them the network shows in an editable Networks list instead.

To register a passkey: sign in to the account console
(`http://localhost:8080/realms/testnet/account`, Signing in, Passkey), or
give the user the `webauthn-register-passwordless` required action. In a
headless run, a Chromium virtual authenticator over CDP stands in for the
device (`WebAuthn.addVirtualAuthenticator`, ctap2, internal, resident key,
user verification).
