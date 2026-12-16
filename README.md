<!-- SPDX-License-Identifier: AGPL-3.0-only -->

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/assets/branding/anonce-logo-on-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="web/assets/branding/anonce-logo-on-light.svg">
    <img src="web/assets/branding/anonce-logo.svg" alt="Anonce — private, anonymous feedback for verified members" width="300" height="96">
  </picture>
</h1>

<p align="center">Private, anonymous feedback for verified members.</p>

<p align="center">
  <a href="https://github.com/mandipnotroot/anonce-platform/actions/workflows/ci.yml"><img src="https://github.com/mandipnotroot/anonce-platform/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI workflow status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg" alt="License: AGPL-3.0-only"></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/status-released-orange.svg" alt="Released"></a>
</p>

<p align="center">
  <a href="#quickstart-disposable-local-https">Quickstart</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CODE_OF_CONDUCT.md">Code of Conduct</a>
</p>

A Go/PostgreSQL modular monolith serves HTML, CSS, and vanilla browser ES modules
with locally bundled cryptography and same-origin HTTPS.

Anonce is released; use synthetic data. See the
[security limitations](SECURITY.md#security-limitations).

## Features and browser usage

- Register, unlock an encrypted vault, and save a 12-word recovery phrase.
- Create or join organizations; owners and admins manage membership.
- Encrypt review titles, descriptions, and questions, including drafts; publish
  signed encrypted reviews for members approved at publication.
- Obtain blind response authorizations through approved membership.
- Submit encrypted answers anonymously; only the review creator decrypts and exports responses.
  The response page explains who can see what.
- Change passwords or recover access on another device.
- If response delivery is uncertain, use **Check status** or retry the saved pending
  response in the original browser; do not create a new response just because a
  network request failed.

## Architecture and trust

```mermaid
flowchart LR
accTitle: Anonce deployment trust boundaries
accDescr: Browser-held plaintext and private keys connect through one Caddy configuration using local or public HTTPS. The Go service initializes its schema and keys before serving and checks both database roles for readiness. Server signing keys stay separate.
    subgraph Client[Trusted browser boundary]
        Browser[Member or creator browser<br/>Unlocked secrets and plaintext]
    end
    subgraph Service[Deployment boundary]
        Proxy[Caddy<br/>Local CA or public ACME HTTPS]
        App[Go service<br/>Schema and keys initialized before serving]
        DB[(PostgreSQL<br/>Encrypted vaults, reviews, answers<br/>Operational metadata)]
        Keys[Protected server keys<br/>CA, blind issuer, receipt signer]
        Proxy <-->|Ciphertext and public state| App
        App -.->|Healthy before proxy startup| Proxy
        App -->|Member database role| DB
        App -->|Restricted anonymous database role| DB
        App --> Keys
    end
    Browser -->|Authenticated HTTPS: vault, membership, issuance| Proxy
    Browser -->|Credential-free HTTPS: encrypted response| Proxy
    Proxy -->|Encrypted content and envelopes| Browser
    Proxy -->|Encrypted results and signed receipts| Browser
```

Client private keys, review content keys, vault keys, password/recovery material,
and question/response plaintext remain browser-only. Membership CA, blind issuer,
and receipt signing keys are distinct server-only keys. Anonymous requests omit
credentials.

Publication encrypts the question-content key separately for every currently
approved member, including the creator. Later-approved members receive no
historical keys, and ordinary review links contain no keys. Only the creator
holds answer decryption keys.

Important limits:

- Browser-delivered code must be trusted. Anonce does not protect anonymity against
  malicious served code, operators/issuers, or network/timing correlation.
- Operational metadata and ciphertext lengths remain visible to the server.
- Dashboard completion means “Completed on this browser,” not server-tracked participation.
- Public password-derived keys allow offline guessing; use strong unique passwords.
- Password or phrase rotation does not revoke old vault snapshots.

See [architecture and trust boundaries](docs/architecture.md) for details.

## Quickstart: disposable local HTTPS

This walkthrough uses Debian/Ubuntu Linux with rootful Docker. Install Docker
Engine with Compose v2 or later, Git, Python 3, curl, and `ca-certificates`; you
also need `sudo`. Go and Node.js are built inside the images, and the database
uses PostgreSQL 19. For rootless Docker or other hosts, see
[key permissions](docs/operations.md#server-key) and
[certificate trust](docs/operations.md#trust-local-https).

Run the following from a fresh checkout. Keep existing `.env` files, keys, and
volumes when restarting an existing deployment.

```sh
git clone https://github.com/mandipnotroot/anonce-platform.git
cd anonce-platform
```

1. Create a private `.env` with three separately generated database passwords
   and matching role URLs. This script refuses to overwrite an existing `.env`
   and does not print credentials. Hex passwords need no URL escaping.

   ```sh
   umask 077
   python3 - <<'PYCONFIG'
   from pathlib import Path
   import secrets
   import subprocess

   admin, member, anon = (secrets.token_hex(32) for _ in range(3))
   revision = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
   values = {
       "ANONCE_DOMAIN": "anonce.local",
       "ANONCE_SOURCE_URL": f"https://github.com/mandipnotroot/anonce-platform/tree/{revision}",
       "POSTGRES_PASSWORD": admin,
       "ANONCE_MEMBER_DB_PASSWORD": member,
       "ANONCE_ANON_DB_PASSWORD": anon,
       "DATABASE_URL": f"postgres://anonce_member:{member}@db:5432/anonce?sslmode=disable",
       "ANON_DATABASE_URL": f"postgres://anonce_anon:{anon}@db:5432/anonce?sslmode=disable",
       "ANONCE_SERVER_KEY_FILE": "./secrets/server_key",
   }
   lines = []
   for line in Path(".env.example").read_text().splitlines():
       name = line.partition("=")[0]
       lines.append(f"{name}={values[name]}" if name in values else line)
   with Path(".env").open("x") as config:
       config.write("\n".join(lines) + "\n")
   PYCONFIG
   ```

   If you modify the checkout, update `ANONCE_SOURCE_URL` in `.env` to publicly
   accessible complete corresponding source for your deployed code, including
   modifications and build instructions. Do not commit `.env` or keys.

2. Create the server master key: exactly 32 random bytes, encoded as unpadded
   base64url. The command refuses to overwrite an existing key. Give the
   application's runtime UID 65532 exclusive read access:

   ```sh
   mkdir -p secrets
   chmod 700 secrets
   umask 077
   python3 - <<'PYKEY'
   from pathlib import Path
   import secrets

   with Path("secrets/server_key").open("x") as key:
       key.write(secrets.token_urlsafe(32) + "\n")
   PYKEY
   sudo chown 65532:65532 secrets/server_key
   sudo chmod 0400 secrets/server_key
   ```

   Preserve this key with the database; replacing it makes existing server keys
   unreadable. Rootless/user-namespace Docker needs different host UID mapping.

3. Map the hostname to this machine. If `/etc/hosts` already contains
   `anonce.local`, update that entry instead of adding a second one:

   ```sh
   printf '127.0.0.1 anonce.local\n' | sudo tee -a /etc/hosts >/dev/null
   ```

4. Make sure ports 80/443 are free, then validate and start the stack.
   **Compose publishes these ports on all interfaces.** Restrict access with
   your host firewall if this should only be reachable locally.

   ```sh
   docker compose config --quiet
   docker compose up -d --build
   docker compose ps
   ```

   Wait for the database and app to become healthy and Caddy to start. Caddy
   automatically issues the local HTTPS certificate; no TLS configuration edit
   or public domain is needed.

5. Export Caddy's public local root certificate and trust it on this host:

   ```sh
   docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./secrets/anonce-local-ca.crt
   sudo install -m 0644 ./secrets/anonce-local-ca.crt /usr/local/share/ca-certificates/anonce-local-ca.crt
   sudo update-ca-certificates
   curl --fail --silent --show-error https://anonce.local/readyz
   ```

   If the root certificate is not present yet, wait for Caddy to finish starting
   and retry the copy. Export only `root.crt`, never `root.key`. These certificates
   are issued by Caddy's local CA, not a publicly trusted CA. Restart the browser;
   if it uses a separate certificate store, import `secrets/anonce-local-ca.crt`
   there as a trusted certificate authority. Trust this CA only for your own
   deployment; a browser warning bypass does not establish trusted HTTPS or the
   secure context needed by browser cryptography.

Open **https://anonce.local** and register. Other devices need a hosts entry
pointing to the Docker host's LAN address and must trust the same Caddy local root certificate;
see [local HTTPS trust](docs/operations.md#trust-local-https).

Stop without deleting database or certificate volumes:

```sh
docker compose down
```

Restart with `docker compose up -d` from the same directory and Compose project.
Do not use `down -v`. After you finish using local HTTPS, remove its trust:

```sh
sudo rm /usr/local/share/ca-certificates/anonce-local-ca.crt
sudo update-ca-certificates
```

Also remove any browser-specific CA import. For public-domain HTTPS, optional
backups, and other settings, see [operations](docs/operations.md).

## Development checks

```sh
make browser
make test
make vet
```

Database integration tests require both `ANONCE_TEST_DATABASE_URL` and
`ANONCE_TEST_ANON_DATABASE_URL` for distinct roles in a disposable database;
they skip without those variables. See
[verification checks](CONTRIBUTING.md#verification-checks)
for check details, browser E2E setup, and coverage guidance.

## Documentation

- [Architecture and threat boundaries](docs/architecture.md)
- [Cryptographic protocol and formats](docs/protocol.md)
- [OpenAPI contract](docs/openapi.yaml)
- [Operations and local HTTPS](docs/operations.md)
- [Testing and verification](CONTRIBUTING.md#verification-checks)

## Contributing and license

[Source](https://github.com/mandipnotroot/anonce-platform) ·
[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) ·
[Code of Conduct](CODE_OF_CONDUCT.md)

Original material is **AGPL-3.0-only**, not “or later”; see [LICENSE](LICENSE).
Network deployments must offer complete corresponding source for their exact
version, including modifications. Preserve
[third-party licenses](THIRD_PARTY_NOTICES.md).
