<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Security policy

## Supported versions

- Security fixes target the latest release, v0.1.0. No production version is supported.
- Do not use Anonce for sensitive production data. No independent security audit
  or production-readiness assurance is claimed.

## Reporting a vulnerability

- Submit a private [vulnerability report](https://github.com/mandipnotroot/anonce-platform/security/advisories/new).
  Do not disclose vulnerability details in public issues or pull requests.
- Include the affected revision, reproduction steps using synthetic data,
  expected and actual behavior, and potential impact.
- Do not include real credentials, private keys, recovery phrases, plaintext
  responses, or identifying submission data.
- If private reporting is unavailable, wait until a private channel is available.

## Handling reports

- Reports require maintainer assessment; no response or remediation deadline is
  promised.
- Keep details private while assessment and remediation are coordinated.
- Test only systems you own or have explicit permission to assess. Do not access
  other users' data or disrupt services.

## Security limitations

- Upstream container-component advisories remain unresolved.
- Account enumeration is only partly mitigated: `auth/params`, login challenges,
  and sign-in return deterministic decoys for unknown emails
  ([protocol](docs/protocol.md#decoy-accounts-for-unknown-emails)). Registration
  still returns `email_exists`, because no email verification exists. Repeated
  observation over time can reveal a real account, since its salt and epoch change
  with credential changes. Epochs above 5 are suggestive. Timing is made comparable,
  not proven equal.
- Issuance and submission records are not fully unlinkable:
  - While both exist, database row order and transaction IDs (for example `xmin` and `ctid`) can still link an issuance to a submission. Issuance rows are deleted after a review closes.
  - Count changes while a review is open reveal arrival times, because creators can read answers live.
  - Backups, WAL, and not-yet-vacuumed storage may retain deleted rows.
  - Network or timing correlation and malicious served code are not prevented
    ([privacy boundary](docs/architecture.md#privacy-boundary)).
  - After a review closes, an unconfirmed response cannot be recovered from a different browser.
- See [architecture and trust boundaries](docs/architecture.md),
  [protocol](docs/protocol.md), and [deployment guidance](docs/operations.md)
  for security assumptions and limitations.
- [Verification checks](CONTRIBUTING.md#verification-checks) document test coverage,
  not a completed audit or production approval. Independent security review is
  optional and no completed audit is claimed.
