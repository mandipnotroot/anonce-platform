<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Architecture and trust boundaries

- See [protocol.md](protocol.md) for cryptographic formats, [openapi.yaml](openapi.yaml) for HTTP contracts, and [verification requirements](https://github.com/mandipnotroot/anonce-platform/blob/main/CONTRIBUTING.md#verification-checks) for release checks.

## Boundaries

| Boundary            | Responsibility and sensitive state                                                                                                                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser             | HTML/CSS/JavaScript ES modules with locally bundled crypto. Holds password/recovery material, authentication and membership seeds, review content keys, recipient private keys, vault master key, unblinding secrets, and review/response plaintext.              |
| Go modular monolith | Separates authentication, organization authorization, vault, reviews, issuance, anonymous submission, and receipts. Stores public authentication keys, encrypted review content, and encrypted vault objects, not browser secrets or plaintext questions/answers. |
| Server signing keys | Separate protected-at-rest membership CA, per-review RSA blind issuer, and Ed25519 receipt keys. Keys are not interchangeable.                                                                                                                                    |
| PostgreSQL          | Parameterized SQL and transactional state changes enforce quotas, replay protection, and idempotency. Database integrity remains a trust requirement.                                                                                                             |

```text
Review publication and response flow

Participants
  C  Creator browser
  M  Snapshot member browser
  S  Go service
  D  PostgreSQL

Memberships approved at snapshot start get content-key envelopes.
Later approvals do not.

Phase 1 - publication
  C: Encrypt title, description and questions.
     Retain answer private key in creator vault.
  C -> S: Authenticated publication start: signed encrypted descriptor
  S -> D: Freeze approved recipient snapshot
  Repeat for each frozen recipient page:
    C -> S: Authenticated recipient page request
    S -> C: At most 100 authenticated recipient keys
    C: Verify recipient bindings and HPKE-seal content key per member
    C -> S: Authenticated bounded envelope upload
    S -> D: Bulk stage validated envelopes
  C -> S: Authenticated finalize
  S -> D: Atomically publish complete snapshot and descriptor

Phase 2 - currently approved snapshot member access and issuance
  M -> S: Authenticated review access
  S -> M: Encrypted content and caller's HPKE content-key envelope
  M: Verify descriptor, open envelope and decrypt content
     (Browser-held X25519 key; envelope binds descriptor, member and key ID)
  M: Encrypt answers to creator public key.
     Prepare blind authorization.
  M -> S: Authenticated issuance request with encrypted pending state
  S -> D: Atomically save pending state, reserve quota and cache signature
  S -> M: Blind signature

Phase 3 - credential-free response and acceptance
  M: Unblind authorization
  M -> S: Submission with credentials omitted: authorization and ciphertext
  S -> D: Atomically store ciphertext, spend, and signed receipt
  S -> M: Signed acceptance receipt
  M: Verify receipt against trusted keys and submission context.
     Save local acceptance.

Phase 4 - creator-only result decryption
  C -> S: Authenticated creator result request
  S -> C: Encrypted answers and signed receipts
  C: Verify trusted receipt signature and item ID
  C: Match deployment, review, descriptor, issuer and response hashes
  C: Decrypt with creator-only answer private key

Server sees access metadata and ciphertext lengths, not content or answers.
Credential-free transport does not prevent network/timing correlation.
```

- The browser encrypts review titles, descriptions, and complete questions before draft creation.
- Signed descriptors contain encrypted content, not plaintext questions.
- Publication snapshots all approved memberships and encrypts the content key separately to each account's independent X25519 encryption key.
- Overview access unwraps only the caller's envelope; ordinary links contain no secret.
- Later approvals receive no historical envelopes.
- The separate X25519 answer recipient private key stays in the creator's encrypted vault; content keys cannot decrypt answers.
- Anonymous transport remains separate from authenticated issuance.

## Browser code organization

| Module                                                 | Responsibility                                                                                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web/js/main.js`, `web/js/ui/`                         | Entry point, router, state, permissions, components, and views: rendering, navigation, and user interaction; calls the application facade.          |
| `web/styles/`                                          | Stylesheets by concern (tokens, base, header, layout, cards, components, forms, lists, questions, account, states, feedback, focus, forced colors). |
| `web/assets/icons.svg`, `ui/components/icons.js`       | One same-origin SVG sprite of Lucide icons in `currentColor`; the list naming each icon's meaning.                                                  |
| `web/js/app/index.js`                                  | Public application facade; its exports are the UI-facing contract.                                                                                  |
| `web/js/app/session.js`                                | Shared session state, generation-based cancellation, and server configuration.                                                                      |
| `web/js/app/auth.js`, `credentials.js`                 | Registration, sign-in, session restoration, sign-out; password change, recovery rotation, and account recovery.                                     |
| `web/js/app/vault.js`, `device-cache.js`               | Vault unlocking, review keys, credential wrappers; opt-in device-bound encrypted unlock cache (v2).                                                 |
| `web/js/app/member-request.js`                         | Challenge-signed member requests and idempotent mutations.                                                                                          |
| `web/js/app/organizations.js`                          | Organizations, members, invites, and membership certificates.                                                                                       |
| `web/js/app/reviews.js`, `review-view.js`              | Review lifecycle; review views and member content-key opening.                                                                                      |
| `web/js/app/descriptors.js`                            | Public descriptor fetch and verification; envelope receipt verification.                                                                            |
| `web/js/app/publication.js`                            | Publication preparation, verified recipient paging, and resumable envelope upload/finalization.                                                     |
| `web/js/app/pending.js`, `responses.js`, `receipts.js` | Pending response records and issuance; response preparation, listing, export; submission and receipts.                                              |
| `web/js/lib/strict-json.js`                            | Bounded vault JSON parsing with duplicate-key rejection.                                                                                            |
| `web/js/lib/api.js`                                    | HTTP transport, wire encoding, CSRF handling, and safe user-facing errors.                                                                          |
| `web/js/lib/storage.js`                                | IndexedDB transactions and encrypted record/device-cache persistence.                                                                               |
| `web/js/crypto/`                                       | Versioned cryptographic operations and validation (`index.js` facade over encoding, config, kdf, keys, vault, descriptor, response, authorization). |
| `web/dist/`                                            | Generated, git-ignored crypto and storage bundles.                                                                                                  |
| `tests/web/`                                           | Browser tests by area (`app`, `crypto`, `lib`, `ui`) with shared helpers; not served.                                                               |

- Application and UI modules are served as native ES modules. Crypto and storage
  dependencies are bundled into `web/dist/` by `scripts/build.mjs`; edit their
  source, not bundles.
- Session state lives in one shared `store` object in `web/js/app/session.js`;
  each operation captures its owner and generation and re-checks them after every
  asynchronous step.
- Public function exports in `web/js/app/index.js` are the UI-facing contract;
  internal module extraction must preserve their arguments, results, and error
  behavior.

## State and transactions

### Accounts and membership

| Operation           | State and security behavior                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| Session creation    | Binds account, scope, credential epoch, and expiry. Challenge consumption is one-use and atomic. |
| Credential rotation | Uses epoch compare-and-swap and revokes existing sessions and challenges.                        |
| Password change     | Rewraps the same vault key, preserving objects.                                                  |
| Recovery session    | Allows only vault reads/writes, credential reset, and logout.                                    |

- Membership signing keys are separate from password/recovery authentication keys.
- The browser proves possession directly, without a CSR.
- Account X25519 encryption keys are independent of membership signing keys.
- A deployment/account-bound Ed25519 signature authenticates their binding.
- Private keys remain inside browser-encrypted vault and device-cache state.
- The server issues Ed25519 X.509 leaves from its Ed25519 CA: DigitalSignature only, CA=false, and bounded validity.
- URI SAN: `urn:anonce:deployment:<deployment>:org:<org>:member:<membership>`.
- Database roles, approval, and revocation remain authoritative.
- A certificate alone is not sufficient authorization.

| Verification boundary           | Checks and limits                                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser descriptor verification | Authenticates signature, certificate profile, deployment, organization, and certified membership key.                                                                |
| Publication                     | Server checks internal creator/membership association. Public descriptor v3 omits account IDs; its certificate binds organization and membership, not an account ID. |
| Historical browser decoding     | Checks certificate signatures/profile but ignores current validity, preserving decryption after expiry.                                                              |
| Backend publication/issuance    | Enforces current certificate validity and membership revocation.                                                                                                     |
| Historical trust                | Browser verification cannot prove signing time, historical approval, or absence of revocation. There is no trusted timestamp guarantee.                              |

- Same-device unlock is opt-in: the sign-in form's unchecked-by-default "Keep this browser unlocked (not for shared devices)" option. Without it nothing is written to the device cache.
- The cache (v2) is an exact-key allowlist of the vault master key, membership seed, account encryption private key, credential parameters and pending creation/publication state. It never holds the authentication seed, CSRF token or session object. It expires after 12 hours, and a mismatched credential epoch, expiry, `401` or decryption failure deletes it.
- Logout deletes the device cache, its device key and the account's sealed local records (pending responses, receipts). Server copies of issuance-pending objects stay recoverable after sign-in.
- Same-device unlock trusts the origin; it does not protect against malicious served JavaScript, XSS, or profile backups. Logout cannot revoke copied capabilities or state. The cache's authenticated data binds the credential epoch, not a revision, so someone with access to the browser profile can restore an older copy from the same epoch.
- See [vault mechanics](protocol.md#vault) for cache behavior and snapshot limits.

- Expiry is checked and stale cache records are cleaned during restore, after the session lookup; there is no proactive pre-session expiry cleanup.

### Trust anchor pinning

- On first use the browser stores `{deployment_id, SHA-256 of the membership CA certificate, receipt key IDs}` in `localStorage` (`anonce.trust.v1`) before it accepts the server configuration.
- Later loads require the same deployment ID and CA hash; the served receipt keys must include every pinned key (rotation adds keys, and the pin grows to the union).
- Any other change blocks every flow with a "Server identity changed" screen showing the previously trusted and presented fingerprints. **Trust this new server identity** clears the pin and pins the new one; **Check again** retries.
- The fingerprint is `base64url(SHA-256(E("trust-anchors-v1", deployment_id, SHA-256(CA DER))))` in groups, shown on the account page and on that screen. Compare it through a channel outside the service.
- Limits: there is no first-use protection (a first visit to a malicious server pins it); clearing site data resets the pin; malicious served code can bypass the check. Admin-signed approvals, rosters and a transparency log are not implemented.
- Receipt keys added to the served configuration are accepted silently as a union with the pinned keys, so an operator, who holds the signing keys, can serve per-client receipt keys and thereby tag clients; pinning does not close this.

### Browser session concurrency

- Browser operations capture a session generation before asynchronous work.
  Session changes invalidate that generation; stale operations must not install
  unlocked state or persist it after logout or account switching.
- Operations tied to unlocked state also check the captured state object's
  identity. Preserve these checks around network, cryptographic, and storage
  awaits when refactoring browser flows.
- Cookie-mutating authentication requests are serialized because responses can
  change the browser's session cookie even when their returned data is stale.
- Storage guards run before persistence. Logout wipes the in-memory key buffers
  it owns and attempts to delete device-cache state and sealed local records,
  reporting cleanup failures; this does not erase copied secrets.

### Reviews, issuance, and acceptance

| Operation            | State and security behavior                                                                                                                                                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft/publication    | Draft creation atomically stores encrypted content and the creator's encrypted content/recipient keys. Drafts are revisioned. Publication freezes signed descriptor bytes containing the saved encrypted envelope. Each review has a dedicated RSA issuer. |
| Quota                | `max_responses` is a configurable positive integer, default 1, limiting authorizations **per member**, not global submissions.                                                                                                                             |
| Issuance reservation | Locks the organization and review rows, checks active membership and eligibility, and reserves unique `(review,membership,slot)` with `slot <= max_responses`. It takes no row lock on `member.accounts` or `member.memberships`.                          |
| Issuance retry       | Each new issuance uses a new `request_id`. The same ID and request hash, sent with a new challenge, returns the cached signature; changed content conflicts. After the review closes and its issuance rows are purged, a retry returns 410 `closed`.       |
| Issuance commit      | Saves encrypted pending state and quota/signature cache atomically.                                                                                                                                                                                        |
| Revocation           | Blocks future issuance, not already issued tokens.                                                                                                                                                                                                         |
| Existing spend       | An identical submission hash returns the original receipt even after closure; a different hash conflicts.                                                                                                                                                  |
| New acceptance       | Validates eligibility, signature, and ciphertext framing, then atomically inserts spend, ciphertext, and signed receipt and increments `accepted_count` before replying.                                                                                   |

- `issued_count` and aggregate `accepted_count` are separate; neither implies the other.
- Only committed encrypted records contribute to `accepted_count`, not issuance, rejected requests, rollbacks, or retries.
- Submission storage has no member/account/session/issuance-request column or identifying logs.
- Never join issuance to submissions.
- The server cannot validate encrypted question or answer semantics.
- Browser validation enforces content and answer rules.
- One unreadable response must not block other reviewer results or exports.
- Receipts record only the UTC acceptance day ([protocol](protocol.md#response-encryption-and-receipts)).
- The creator and members page submissions with `enc`, `ciphertext`, `prepared_message`, `signature` and `receipt`. The browser verifies the RFC 9474 signature against the descriptor's issuer key, the authorization prefix binding review, descriptor and issuer, and recomputed response hashes, and counts duplicates once. Pages stop at 4 MiB of ciphertext or 50 rows, with at least one row.

#### Submission timing

- After authorization commits, the browser submits with credentials omitted. Authorization and the anonymous POST are distinct requests.
- Transient failures use retry backoff. Closing the tab can interrupt delivery, so an uncertain outcome should be checked using the saved response.
- Observers can correlate the closely timed authorization and submission. Separate credential-free transport does not establish unlinkability or prevent correlation by IP, arrival order in a small group or malicious served code.

#### Issuance purge after close

- After a review closes (manually or when `closes_at` passes), its `member.issuances` rows and the matching pending vault objects are deleted.
- When no issuance rows remain, one transaction closes the anonymous review row, then copies a closed review's submissions to a temporary table, deletes them and inserts them again ordered by `token_hash`. The rows get fresh TOAST chunks, a physical order unrelated to arrival and one new transaction ID (`xmin`), marks the review purged and clears its blind-issuer private key. `VACUUM (FREEZE)` then runs on the affected tables so dead row versions and lock bits are not retained. Both steps are retried by later passes.
- This removes arrival order and per-row transaction IDs from the live tables. It does not touch copies elsewhere (see the residual limits below).
- Deletion follows promptly after a manual close; otherwise it happens within about a minute, including for reviews that were already closed ([operations](operations.md#background-cleanup)).
- `issued_count`, `accepted_count`, content-key envelopes, submissions, and receipts are kept.
- Afterwards, `GET` of an issuance returns 404 and an issuance retry returns 410 `closed`.
- Accepted tradeoff: an exact submission retry and receipt lookup still work from the original browser, but an unconfirmed response can no longer be recovered from a different browser after close.

#### Identity rows and lock-free parent checks

- Issuance and the pending-object write must not leave a transaction ID on any identity row. PostgreSQL's foreign-key check takes a key-share lock on the parent row and records the locker's transaction ID there, which would sit beside the submission's. The schema therefore has no foreign keys from `member.issuances.membership_id` to `member.memberships` or from `member.vault_objects.account_id` to `member.accounts`. Issuance takes no row lock on `member.accounts` or `member.memberships`; the organization lock serializes membership changes.
- Integrity that those keys declared is enforced by triggers instead: `BEFORE INSERT OR UPDATE` checks the parent exists with a plain, lock-free `SELECT` (SQLSTATE `23503`), and `BEFORE DELETE` and `BEFORE TRUNCATE` guards on `member.accounts` and `member.memberships` reject every deletion. No code path deletes those rows; leaving an organization sets `state='revoked'`.
- Trade-off: integrity is enforced by project triggers, not declared constraints. A superuser, a trigger disabled by `session_replication_role`, or a restore that bypasses triggers can orphan rows; a future delete path must serialize with issuance under the organization lock and change the guards, never take a row lock on identity rows. The issuance purge treats a row without a membership as an orphan and deletes it.
- Residual: a dump taken before the purge, and WAL, backups, snapshots and replicas, still hold arrival-order metadata and the earlier transaction IDs. Account-side vault writes carry their own write order and transaction IDs in `member.vault_objects`, which the scrub does not rewrite. Newly saved receipts are browser-only; saving one does not write to the server vault.
- The atomic scrub has its own bounded budget (35 minutes), independent of the issuance-deletion pass. This does not guarantee completion for maximum-volume reviews: available disk space and throughput still matter.

### Browser publication retries

- Publication persists its start request, current envelope batch, and finalize
  request in the encrypted device cache before sending them. A retry reuses the
  saved request rather than generating another request ID or envelope batch.
- Acknowledged batches advance the saved recipient cursor. Finalization starts
  only after all recipient envelopes have been acknowledged.
- Network errors, server errors, rate limits, and malformed success replies keep
  pending publication state because the outcome may be unknown. Other HTTP 4xx
  responses discard that pending publication attempt.
- A successful finalization response removes the pending attempt. Session-generation
  checks still apply throughout retries; publication cannot continue writing
  unlocked state after its owning session changes.

## Privacy boundary

- Review links contain no content keys.
- The server stores per-member encrypted key envelopes and can observe recipient/access metadata, not their plaintext keys.
- Revocation cannot erase previously obtained content or keys.
- This version has no content-key rotation.
- Review content is not padded: ciphertext lengths remain visible.
- Encrypted answers are space-padded to size classes; the class remains visible ([protocol](protocol.md#response-encryption-and-receipts)).
- Review/org/creator IDs, certificates, public keys, schedules, quotas, revisions, and counts remain server-visible.
- Quotas and schedules remain plaintext because the server enforces them; public descriptors omit them.
- Public descriptors omit creator account IDs and retain organization/membership IDs and certificates for trust verification.
- Member review responses expose an `is_creator` flag instead of account IDs.
- Only creators receive review settings, revisions, and activity counters.
- These are disclosure restrictions, not E2EE against the server.
- Encryption does not protect plaintext copies or snapshots retained outside the encrypted format.

- Public/anonymous fetches use `credentials: "omit"`, `referrerPolicy: "no-referrer"`, and `redirect: "error"`.
- On anonymous and public routes, the proxy strips Cookie and Authorization; on every route it strips the identifying headers listed in [operations](operations.md#persistent-state-and-runtime-boundaries). The backend rejects Cookie/Authorization on those routes rather than using them. The proxy itself still sees client addresses.
- Non-anonymous routes receive the connecting address in `X-Anonce-Client-IP`; the backend hashes it with a per-process key into in-memory rate-limit windows and never stores or logs it. Anonymous routes receive no client address and use only a global concurrency bound, so no per-client state exists for submissions ([rate limits](operations.md#rate-limits-quotas-and-timeouts)).
- Logs, telemetry and errors must not recreate an identifying submission trail.

- Overview completion state derives only from locally encrypted records with verified acceptance receipts.
- “No response from this browser yet” does not mean no submission exists.
- Another browser or cleared local state may show no completion.
- There is no named completion API or join between issuance and submissions.

- Authenticated issuance pending objects use fixed 1 MiB plaintext padding before vault encryption to prevent direct response-length linkage.
- Older retained objects remain exposed to that linkage.
- Response lengths, timing and other deployment metadata remain observable.
- Before decrypting a reviewer result, the browser verifies a receipt binding the encrypted envelope to its deployment, review, descriptor, and issuer.
- This detects unsigned ciphertext replacement; it does not establish complete database integrity.
- A database-write attacker can delete or replay accepted records, roll back history, or remove spend state and reuse stored bearer authorizations through the honest signing endpoint.
- Acceptance also trusts database-held issuer context.
- Protect database integrity and retain trusted historical receipt public keys in the deployment configuration.

- Remaining linkage limits:
  - While issuance and submission records both exist, row order and `ctid` can still link them, and an issuance's transaction ID is adjacent to the submission's. Issuance no longer writes transaction IDs on identity rows, and the post-close scrub gives a review's submissions one new transaction ID and an order unrelated to arrival, and clears the issuer key; before that scrub the window remains.
  - Count changes while a review is open reveal arrival times, because creators can read answers live.
  - Backups, WAL, and not-yet-vacuumed storage may retain deleted rows ([operations](operations.md#backup-and-restore)).
- This does not hide network IP/timing correlation, tiny anonymity sets, malicious served JavaScript, operator access, issuer minting or server-CA substitution.
- Rotating a recovery phrase does not revoke compromised encrypted snapshots: full compromise repair requires a new vault key, object re-encryption and membership-key rotation.

## Accepted limits and deferred hardening

These are known and intentionally not fixed in this version.

| Topic                         | Position                                                                                                                                                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server rollback               | A malicious server can serve older state, including an older draft the creator then signs. The browser decrypts and validates the server copy; there is no cross-device client state to detect rollback.                                                             |
| Membership key reuse          | One membership key per account is certified in every organization and appears in public descriptors, so a link holder can tell one person created reviews in several organizations. Per-organization keys are not implemented.                                       |
| Content-key commitment        | The content AEAD does not commit to its key. A descriptor v4 with a commitment is deferred because it would not fit strict JSON handling.                                                                                                                            |
| Encryption key ID             | `encryption_key_id` and the account ID in the recipient directory are stable across reviews and organizations. Every review creator, including non-admin ones, sees account IDs of all approved members. Per-review key IDs need a format change and are deferred.   |
| Registration oracle           | `email_exists` remains because no email verification exists; registration is rate limited per client.                                                                                                                                                                |
| Member lookup by owners       | An organization owner or admin can probe whether an email has an account (`404 account_not_found`) and add it without its consent. This equals the registration oracle; it is rate limited per account. A consent step is deferred.                                  |
| Offline guessing after a leak | A database leak exposes each account's Argon2id salt and parameters and its password public key, so weak passwords can be guessed offline and an unwrapped vault holds creators' answer keys. The 12-character UI minimum helps; a pepper or OPRF is deferred.       |
| Trusted Types                 | No Trusted Types policy is enforced; every user-controlled `innerHTML` sink is escaped. Enforcement needs live-browser validation of each sink and bundled library and is deferred.                                                                                  |
| Live counters                 | A creator can list submissions while a review is open, so coarsening counters would not hide arrival times.                                                                                                                                                          |
| Role semantics                | A demoted review creator keeps authority over the reviews they created (update, delete, publish, close); this is intended.                                                                                                                                           |
| Publish certificate check     | Publication verifies the descriptor certificate cryptographically (CA signature, URI and key) and does not compare it with the stored certificate, so renewals stay valid.                                                                                           |
| Key management                | There is no rotation for the master key, the membership CA or the receipt key (see [operations](operations.md#key-continuity-and-rotation-limits)), and no rotation for account keys: a compromised account needs a new account. Go does not zeroize keys in memory. |
| Database roles                | `anonce_member` owns both schemas, so the role split protects member data from the anonymous path only; a member-path compromise reaches the anonymous tables. A separate schema-owner role is deferred.                                                             |
| Single process limits         | Rate limits are in memory and per process.                                                                                                                                                                                                                           |
| Dependencies                  | The blind-signature library (CIRCL) uses a non-CRT private exponentiation with base blinding and a fault check. It is tracked upstream; no replacement exists in the standard library.                                                                               |

## Product limits

- Organization lists have no cursor; member lists return at most 100 entries per page using `after`/`next`.
- Review and submission lists return at most 50 entries per page using `after`,
  without a configurable `limit`.
- Registration, credential changes, and deletion are not universally retry-cached; issuance and spend idempotency do not imply a global retry guarantee.
- See [OpenAPI](openapi.yaml) for endpoint contracts.
