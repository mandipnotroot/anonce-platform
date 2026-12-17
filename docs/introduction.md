<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Introduction

Anonce is a self-hosted web application for private, anonymous feedback from
verified members. Organization members publish reviews. Approved members answer
with blind-signed authorizations, sent without credentials. Submission records
carry no member identity, and answers are encrypted to the review creator. This
reduces linkability but does not eliminate it; see the
[limitations](#trust-assumptions-and-limits).

## Who it is for

- Teams and communities that need feedback from a known set of members
  without recording who gave each answer.
- Operators who can run Docker Compose, PostgreSQL and a public or local HTTPS
  hostname.
- Reviewers of the design: the protocol and trust boundaries are documented in
  full.

## How it works

- Browsers hold passwords, recovery material, private keys, and review and
  response plaintext. Reviews and answers are encrypted before they leave the
  browser.
- A Go service and PostgreSQL store account emails, organization names,
  memberships and roles, review schedules and quotas, public keys, ciphertext,
  counts, signed receipts, and per-member issuance records. Issuance records and
  matching pending vault objects are deleted by background cleanup after a
  review closes. The service enforces membership, quotas, replay prevention
  and idempotency.
- Members obtain a blind authorization through authenticated issuance, then
  submit with credentials omitted. Only the review creator can decrypt answers.
- The interface is web-only and uses vanilla JavaScript ES modules with locally
  bundled cryptography.

## Trust assumptions and limits

- Browser-delivered code must be trusted. Anonce does not protect anonymity
  against malicious served code, operators or issuers, or network and timing
  correlation.
- Operational metadata and ciphertext lengths remain visible to the server.
- Public password-derived keys allow offline guessing; use strong unique
  passwords.
- Issuance and submission records are not fully unlinkable. While both exist,
  database row order and transaction IDs (`xmin`, `ctid`) can link them;
  backups, WAL and not-yet-vacuumed storage may retain deleted rows; count
  changes while a review is open reveal arrival times.
- Anonce has no completed independent security audit and no production-readiness
  assurance. Use synthetic data only.

See [architecture and trust boundaries](architecture.md) and the
[security policy](https://github.com/mandipnotroot/anonce-platform/blob/main/SECURITY.md#security-limitations).

## Where to go next

- [Getting started](getting-started.md): run a disposable local HTTPS instance.
- [Operations](operations.md): configuration, public domains, backups.
- [Architecture](architecture.md) and [protocol](protocol.md): design and formats.
- [HTTP API](api.md): the OpenAPI contract.
- [Project](project.md): contributing, security reporting, license.
