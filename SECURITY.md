<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Security policy

## Supported versions

- Security fixes target the latest release, v0.1.0. No production version is supported.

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

- Upstream advisories in the pinned PostgreSQL, Caddy, Alpine, Go and Node images and in Go and npm dependencies can remain unresolved until the pins are updated. Dependabot proposes updates; this project does not audit these components, and operators review advisories and validate updated digests ([operations](docs/operations.md)).
- Account enumeration is only partly mitigated: `auth/params`, login challenges,
  and sign-in return deterministic decoys for unknown emails
  ([protocol](docs/protocol.md#decoy-accounts-for-unknown-emails)). Registration
  still returns `email_exists`, because no email verification exists. Repeated
  observation over time can reveal a real account, since its salt and epoch change
  with credential changes. Epochs above 5 are suggestive. Timing is made comparable,
  not proven equal.
- Issuance and submission records are not fully unlinkable:
  - While both exist, row order and `ctid` can still link an issuance to a submission, and the issuance's transaction ID sits next to the submission's. Issuance no longer writes transaction IDs on identity rows. After a review closes, issuance rows are deleted, its submissions are copied out, deleted and re-inserted ordered by `token_hash` (new physical order, fresh TOAST chunks, one new `xmin`) and vacuumed with `VACUUM (FREEZE)`, and its issuer key is cleared. This removes arrival order from the live tables only.
  - Anonymous submission follows authorization in a separate credential-free request; observers can correlate the closely timed requests.
  - Count changes while a review is open reveal arrival times, because creators can read answers live.
  - A dump, backup, snapshot, replica or WAL taken before the scrub still holds the original arrival order, transaction IDs and deleted rows, as does not-yet-vacuumed storage. The pending-vacuum flag does not survive a restart.
  - Account-side vault writes, including pending-object writes, carry write order and transaction IDs in `member.vault_objects`, which the scrub does not touch. Newly saved receipts are browser-only, not server-vault writes.
  - Network or timing correlation and malicious served code are not prevented
    ([privacy boundary](docs/architecture.md#privacy-boundary)).
  - After a review closes, an unconfirmed response cannot be recovered from a different browser.
- Trust anchors are pinned on first use only: a first visit to a malicious server pins it, clearing site data resets the pin, and malicious served code can bypass it ([trust anchor pinning](docs/architecture.md#trust-anchor-pinning)).
- Unlocking a browser is opt-in; the cache expires after 12 hours but copies of it are not revocable.
- Rate limits are in memory and per process. Anonymous routes have no per-client limit by design.
- Known and deferred limits (rollback by a malicious server, shared membership keys, stable key IDs, the existence oracles, offline password guessing after a database leak, no Trusted Types, no key rotation, the database role split and the blind-signature library) are listed in [accepted limits](docs/architecture.md#accepted-limits-and-deferred-hardening).
- Database connections inside Compose are plaintext on an internal network; external databases must use `sslmode=verify-full`.
- See [architecture and trust boundaries](docs/architecture.md),
  [protocol](docs/protocol.md), and [deployment guidance](docs/operations.md)
  for security assumptions and limitations.
- [Verification checks](CONTRIBUTING.md#verification-checks) document test coverage,
  not a guarantee of security.
