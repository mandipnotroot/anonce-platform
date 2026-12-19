<!-- SPDX-License-Identifier: AGPL-3.0-only -->

<h1 align="center">
  <img src="docs/media/hero.webp" alt="Anonce: Say what you really think. Without your name on it. Private, anonymous feedback for verified members. Self-hosted, open source, AGPL-3.0. Shown in a desktop browser and on a phone." width="100%">
</h1>

<p align="center">
  <a href="https://github.com/mandipnotroot/anonce-platform/actions/workflows/ci.yml"><img src="https://github.com/mandipnotroot/anonce-platform/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI workflow status"></a>
  <a href="https://github.com/mandipnotroot/anonce-platform/releases/latest"><img src="https://img.shields.io/github/v/release/mandipnotroot/anonce-platform" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg" alt="License: AGPL-3.0-only"></a>
  <a href="https://mandipnotroot.github.io/anonce-platform/"><img src="https://img.shields.io/badge/docs-mdBook-informational.svg" alt="Documentation site"></a>
</p>

<p align="center">
  <a href="#quickstart-disposable-local-https">Quickstart</a> ·
  <a href="https://mandipnotroot.github.io/anonce-platform/">Documentation</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CODE_OF_CONDUCT.md">Code of Conduct</a>
</p>

Anonce is a self-hosted web application for private, anonymous feedback from
verified members. Organization members publish encrypted reviews. Approved
members answer with blind-signed authorizations, sent without credentials.
Submission records carry no member identity, and answers are encrypted to the
review creator. This reduces linkability but does not eliminate it; see the
[limitations](#trust-model-and-limitations).

## Demo

<p align="center">
  <a href="https://mandipnotroot.github.io/anonce-platform/#demo"><img src="docs/media/anonce-demo-play.webp" alt="Play the 21-second Anonce demo: a member answers a review, sends it without credentials, gets a signed receipt, and the review creator reads the decrypted answers." width="100%"></a>
</p>

<p align="center">
  <a href="https://mandipnotroot.github.io/anonce-platform/#demo">Watch with sound on the documentation site</a> ·
  <a href="docs/media/anonce-demo.mp4">Download MP4 (1080p, 6.4 MB)</a>
</p>

<p align="center"><sub>Music: “Happy Beats / Business Moves Vol. 1” by Sascha Ende, <a href="https://ende.app/en">ende.app</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>), trimmed and mixed with sound effects.</sub></p>

## A quick tour

<table>
  <tr>
    <td width="50%"><img src="docs/media/who-can-see.webp" alt="Know who can see what, before you send: the response page explains what the review creator and the server operator can see, and what can still identify you."></td>
    <td width="50%"><img src="docs/media/answer.webp" alt="Answer in your own words: single choice, multiple choice, or free text questions on desktop and phone."></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/receipt.webp" alt="Proof it arrived, not what you said: a verified, signed receipt confirms the response was accepted without revealing its content."></td>
    <td width="50%"><img src="docs/media/creator-reads.webp" alt="Only the review creator decrypts answers: the creator's Responses tab with decrypted answers and JSON and CSV export."></td>
  </tr>
</table>

<sub>Screenshots use fictional demo data.</sub>

## Features

- Register, unlock an encrypted vault, and save a 12-word recovery phrase.
- Create or join organizations; owners and admins manage membership.
- Encrypt review titles, descriptions, and questions, including drafts; publish
  signed encrypted reviews for members approved at publication.
- Obtain blind response authorizations through approved membership.
- Submit encrypted answers without credentials; only the review creator decrypts and
  exports responses. The response page explains who can see what.
- Change passwords or recover access on another device.
- Recover uncertain deliveries with **Check status** without creating a duplicate
  response.
- Web-only interface built from HTML, CSS, and vanilla JavaScript ES modules
  with locally bundled cryptography.
- Go and PostgreSQL modular monolith deployed with Docker Compose and Caddy
  (local or public HTTPS).

## How it works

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

Client private keys, review content keys, vault keys, password and recovery
material, and question and response plaintext remain browser-only. Membership
CA, blind issuer, and receipt signing keys are distinct server-only keys.
Anonymous requests omit credentials.

Publication encrypts the question-content key separately for every currently
approved member, including the creator. Later-approved members receive no
historical keys, and ordinary review links contain no keys. Only the creator
holds answer decryption keys.

### Trust model and limitations

- Browser-delivered code must be trusted. Anonce does not protect anonymity
  against malicious served code, operators or issuers, or network and timing
  correlation.
- Operational metadata and ciphertext lengths remain visible to the server.
- The Overview shows “You responded on this browser” or “No response from this
  browser yet”; this is browser-local state, not server-tracked participation.
- Public password-derived keys allow offline guessing; use strong unique
  passwords.
- Responses are sent immediately after authorization in a separate,
  credential-free request; observers can correlate the closely timed requests.
- Unlocking on a device is opt-in and expires after 12 hours.
- The browser pins the server's identity on first use and blocks the app if it
  changes.
- Password or phrase rotation does not revoke old vault snapshots.
- Further limits, including partial account-enumeration mitigation and
  incomplete unlinkability of issuance and submission records, are listed in
  [SECURITY.md](SECURITY.md#security-limitations).

See [architecture and trust boundaries](docs/architecture.md) for details.

## Requirements

- Debian/Ubuntu Linux with rootful Docker for the documented walkthrough.
  Other hosts and rootless Docker need different key permissions and
  certificate trust; see [operations](docs/operations.md).
- Docker Engine with Compose v2 or later, Git, Python 3, curl,
  `ca-certificates`, and `sudo`.
- Go and browser builds run inside the images; no local toolchain is needed.
- The database uses PostgreSQL 19 (schema version 4; version 3 databases must
  be recreated, see the [changelog](CHANGELOG.md)).

## Quickstart: disposable local HTTPS

The setup creates a private `.env`, database secret files and a server master key with inline scripts,
adjusts key ownership with `sudo`, maps `anonce.local` in `/etc/hosts`, and
trusts Caddy's local root certificate. The full commands are in the
[getting started guide](docs/getting-started.md), also available on the
[documentation site](https://mandipnotroot.github.io/anonce-platform/getting-started.html).
In outline:

1. Clone the repository; create `.env` and generated database secret files
   under `secrets/`.
2. Create the server master key and give runtime UID 65532 read access.
3. Map `anonce.local` to `127.0.0.1`.
4. Run `docker compose config --quiet`, then `docker compose up -d --build`.
   Compose publishes ports 80 and 443 on all interfaces.
5. Export and trust Caddy's local root certificate, then open
   **https://anonce.local** and register.

Do not use `docker compose down -v`; it deletes database and certificate
volumes. Public-domain HTTPS and backups are covered in
[operations](docs/operations.md).

## Documentation

Read the documentation online at <https://mandipnotroot.github.io/anonce-platform/> or in the repository:

| Topic                           | Repository                                                         |
| ------------------------------- | ------------------------------------------------------------------ |
| Introduction                    | [docs/introduction.md](docs/introduction.md)                       |
| Getting started                 | [docs/getting-started.md](docs/getting-started.md)                 |
| Operations and local HTTPS      | [docs/operations.md](docs/operations.md)                           |
| Architecture and trust          | [docs/architecture.md](docs/architecture.md)                       |
| Protocol contracts              | [docs/protocol.md](docs/protocol.md)                               |
| Member key delivery             | [docs/member-key-delivery.md](docs/member-key-delivery.md)         |
| Publication performance         | [docs/publication-performance.md](docs/publication-performance.md) |
| HTTP API                        | [docs/api.md](docs/api.md), [docs/openapi.yaml](docs/openapi.yaml) |
| Contributing, security, license | [docs/project.md](docs/project.md)                                 |

## Development

```sh
make browser
make test
make vet
```

Database integration tests require both `ANONCE_TEST_DATABASE_URL` and
`ANONCE_TEST_ANON_DATABASE_URL` for distinct roles in a disposable database;
they skip without those variables. See
[verification checks](CONTRIBUTING.md#verification-checks) for check details,
browser E2E setup, and coverage guidance.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, formatting, and the pull
request process, and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Release
history is in the [changelog](CHANGELOG.md).

## Security

Report vulnerabilities privately through a
[GitHub vulnerability report](https://github.com/mandipnotroot/anonce-platform/security/advisories/new);
do not open public issues or pull requests with details. See
[SECURITY.md](SECURITY.md) for supported versions and handling.

## Getting help

- Read the [documentation](https://mandipnotroot.github.io/anonce-platform/).
- Report bugs and request features through
  [GitHub issues](https://github.com/mandipnotroot/anonce-platform/issues);
  blank issues are disabled, so use a template.
- Do not post credentials, keys, recovery phrases, or real response data.

## License

<a href="https://www.gnu.org/licenses/agpl-3.0.html"><img src="docs/images/agplv3-logo.svg" alt="GNU AGPLv3 logo" width="155" height="64"></a>

Original material is **AGPL-3.0-only**, not “or later”; see [LICENSE](LICENSE).
Network deployments must offer complete corresponding source for their exact
version, including modifications. Preserve
[third-party licenses](THIRD_PARTY_NOTICES.md).
