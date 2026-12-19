<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Introduction

Anonce is a self-hosted web application for private, anonymous feedback from
verified members. Organization members publish reviews. Approved members answer
with blind-signed authorizations, sent without credentials. Submission records
carry no member identity, and answers are encrypted to the review creator. This
reduces linkability but does not eliminate it; see the
[limitations](#trust-assumptions-and-limits).

## Demo

<video controls preload="metadata" playsinline poster="media/anonce-demo-poster.webp" width="100%" aria-label="Anonce demo: a member answers a review, sends it without credentials, gets a signed receipt, and the review creator reads the decrypted answers.">
  <source src="media/anonce-demo.mp4" type="video/mp4">
  <a href="media/anonce-demo.mp4">Download the demo video (MP4, 1080p)</a>.
</video>

<sub>21 seconds, with sound. Demo data is fictional. Music: “Happy Beats /
Business Moves Vol. 1” by Sascha Ende, [ende.app](https://ende.app/en)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), trimmed and mixed
with sound effects.</sub>

## A quick tour

<table>
  <tr>
    <td width="50%"><img src="media/who-can-see.webp" alt="Know who can see what, before you send: the response page explains what the review creator and the server operator can see, and what can still identify you."></td>
    <td width="50%"><img src="media/answer.webp" alt="Answer in your own words: single choice, multiple choice, or free text questions on desktop and phone."></td>
  </tr>
  <tr>
    <td width="50%"><img src="media/receipt.webp" alt="Proof it arrived, not what you said: a verified, signed receipt confirms the response was accepted without revealing its content."></td>
    <td width="50%"><img src="media/creator-reads.webp" alt="Only the review creator decrypts answers: the creator's Responses tab with decrypted answers and JSON and CSV export."></td>
  </tr>
</table>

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
  row order (`ctid`) can link them. Issuance leaves no transaction ID on
  identity rows, and closing a review re-inserts its submissions in a different order and vacuums them, but
  backups, WAL and snapshots taken earlier may retain old row versions; count
  changes while a review is open reveal arrival times. Authorization and the
  immediately following credential-free submission are separate requests, but
  observers can correlate their timing.

See [architecture and trust boundaries](architecture.md) and the
[security policy](https://github.com/mandipnotroot/anonce-platform/blob/main/SECURITY.md#security-limitations).

## Where to go next

- [Getting started](getting-started.md): run a disposable local HTTPS instance.
- [Operations](operations.md): configuration, public domains, backups.
- [Architecture](architecture.md) and [protocol](protocol.md): design and formats.
- [HTTP API](api.md): the OpenAPI contract.
- [Project](project.md): contributing, security reporting, license.
