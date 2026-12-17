<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Architecture and trust boundaries

- See [protocol.md](protocol.md) for cryptographic formats, [openapi.yaml](openapi.yaml) for HTTP contracts, and [verification requirements](../CONTRIBUTING.md#verification-checks) for release checks.

## Boundaries

| Boundary            | Responsibility and sensitive state                                                                                                                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser             | HTML/CSS/JavaScript ES modules with locally bundled crypto. Holds password/recovery material, authentication and membership seeds, review content keys, recipient private keys, vault master key, unblinding secrets, and review/response plaintext.              |
| Go modular monolith | Separates authentication, organization authorization, vault, reviews, issuance, anonymous submission, and receipts. Stores public authentication keys, encrypted review content, and encrypted vault objects, not browser secrets or plaintext questions/answers. |
| Server signing keys | Separate protected-at-rest membership CA, per-review RSA blind issuer, and Ed25519 receipt keys. Keys are not interchangeable.                                                                                                                                    |
| PostgreSQL          | Parameterized SQL and transactional state changes enforce quotas, replay protection, and idempotency. Database integrity remains a trust requirement.                                                                                                             |

```mermaid
sequenceDiagram
accTitle: Review publication and response flow
accDescr: Creator publishes encrypted review content and member HPKE key envelopes. A snapshot member verifies and decrypts content, encrypts answers, obtains a blind authorization through authenticated issuance, then submits without credentials. Browsers verify context-bound receipts before recording acceptance or decrypting results.
    participant C as Creator browser
    participant M as Snapshot member browser
    participant S as Go service
    participant D as PostgreSQL
    Note over C,M: Memberships approved at snapshot start get content-key envelopes. Later approvals do not.
    Note over C,S: Phase 1 — publication
        C->>C: Encrypt title, description and questions<br/>Retain answer private key in creator vault
        C->>S: Authenticated publication start: signed encrypted descriptor
        S->>D: Freeze approved recipient snapshot
        loop Frozen recipient pages
            C->>S: Authenticated recipient page request
            S-->>C: At most 100 authenticated recipient keys
            C->>C: Verify recipient bindings and HPKE-seal content key per member
            C->>S: Authenticated bounded envelope upload
            S->>D: Bulk stage validated envelopes
        end
        C->>S: Authenticated finalize
        S->>D: Atomically publish complete snapshot and descriptor
    Note over M,S: Phase 2 — currently approved snapshot member access and issuance
        M->>S: Authenticated review access
        S-->>M: Encrypted content and caller's HPKE content-key envelope
        M->>M: Verify descriptor, open envelope and decrypt content
        Note over M: Browser-held X25519 key<br/>Envelope binds descriptor, member and key ID
        M->>M: Encrypt answers to creator public key<br/>Prepare blind authorization
        M->>S: Authenticated issuance request with encrypted pending state
        S->>D: Atomically save pending state, reserve quota and cache signature
        S-->>M: Blind signature
    Note over M,S: Phase 3 — credential-free response and acceptance
        M->>M: Unblind authorization
        M->>S: Submission with credentials omitted: authorization and ciphertext
        S->>D: Atomically store ciphertext, spend, and signed receipt
        S-->>M: Signed acceptance receipt
        M->>M: Verify receipt against trusted keys and submission context<br/>Save local acceptance
    Note over C,S: Phase 4 — creator-only result decryption
        C->>S: Authenticated creator result request
        S-->>C: Encrypted answers and signed receipts
        C->>C: Verify trusted receipt signature and item ID
        C->>C: Match deployment, review, descriptor, issuer and response hashes
        C->>C: Decrypt with creator-only answer private key
    Note over S: Server sees access metadata and ciphertext lengths, not content or answers.
    Note over M,S: Credential-free transport does not prevent network/timing correlation.
```

- The browser encrypts review titles, descriptions, and complete questions before draft creation.
- Signed descriptors contain encrypted content, not plaintext questions.
- Publication snapshots all approved memberships and encrypts the content key separately to each account's independent X25519 encryption key.
- Dashboard access unwraps only the caller's envelope; ordinary links contain no secret.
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
| `web/js/app/vault.js`, `device-cache.js`               | Vault unlocking, review keys, credential wrappers; device-bound encrypted session cache.                                                            |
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

- Same-device automatic unlock trusts the origin; it does not protect against malicious served JavaScript, XSS, or profile backups.
- Logout cannot revoke copied capabilities or state.
- See [vault mechanics](protocol.md#vault) for cache behavior and snapshot limits.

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
  it owns and attempts to delete device-cache state, reporting cleanup failures;
  this does not erase copied secrets.

### Reviews, issuance, and acceptance

| Operation            | State and security behavior                                                                                                                                                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft/publication    | Draft creation atomically stores encrypted content and the creator's encrypted content/recipient keys. Drafts are revisioned. Publication freezes signed descriptor bytes containing the saved encrypted envelope. Each review has a dedicated RSA issuer. |
| Quota                | `max_responses` is a configurable positive integer, default 1, limiting authorizations **per member**, not global submissions.                                                                                                                             |
| Issuance reservation | Locks member and review rows, checks active membership and eligibility, and reserves unique `(review,membership,slot)` with `slot <= max_responses`.                                                                                                       |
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

#### Issuance purge after close

- After a review closes (manually or when `closes_at` passes), its `member.issuances` rows and the matching pending vault objects are deleted.
- Deletion follows promptly after a manual close; otherwise it happens within about a minute, including for reviews that were already closed ([operations](operations.md#background-cleanup)).
- `issued_count`, `accepted_count`, content-key envelopes, submissions, and receipts are kept.
- Afterwards, `GET` of an issuance returns 404 and an issuance retry returns 410 `closed`.
- Accepted tradeoff: an exact submission retry and receipt lookup still work from the original browser, but an unconfirmed response can no longer be recovered from a different browser after close.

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
- On anonymous routes, the proxy strips Cookie and Authorization; on every route it strips the identifying headers listed in [operations](operations.md#persistent-state-and-runtime-boundaries). The backend rejects Cookie/Authorization on anonymous routes rather than using them. The proxy itself still sees client addresses.
- Logs, telemetry and errors must not recreate an identifying submission trail.

- Dashboard completion derives only from locally encrypted records with verified acceptance receipts.
- “No completion recorded here” does not mean no submission exists.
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
  - While issuance and submission records both exist, database row order and transaction IDs (for example `xmin` and `ctid`) can still link an issuance to a submission. The post-close purge shortens this window; it does not remove it.
  - Count changes while a review is open reveal arrival times, because creators can read answers live.
  - Backups, WAL, and not-yet-vacuumed storage may retain deleted rows ([operations](operations.md#backup-and-restore)).
- This does not hide network IP/timing correlation, tiny anonymity sets, malicious served JavaScript, operator access, issuer minting or server-CA substitution.
- Independent security review is optional; no completed audit is claimed.
- Rotating a recovery phrase does not revoke compromised encrypted snapshots: full compromise repair requires a new vault key, object re-encryption and membership-key rotation.

## Product limits

- Organization lists have no cursor; member lists return at most 100 entries.
- Review and submission lists return at most 50 entries per page using `after`,
  without a configurable `limit`.
- Registration, credential changes, and deletion are not universally retry-cached; issuance and spend idempotency do not imply a global retry guarantee.
- See [OpenAPI](openapi.yaml) for endpoint contracts.
