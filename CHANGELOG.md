<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Changelog

- Notable changes follow [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).
- Releases follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- An mdBook documentation site built from `docs/` (`book.toml`, `make docs`,
  `make docs-serve`) and a GitHub Actions workflow that builds it on pull
  requests and deploys it to GitHub Pages from `main`. The site is configured;
  publishing requires the repository's Pages source to be set to GitHub Actions.
- A confirmation dialog (title, consequence, specific action, Cancel, Escape,
  focus returned to the control) for closing a review, revoking a member and
  discarding an unsaved recovery phrase. The browser's `confirm()` is no longer
  used; a recovery phrase on screen is still never dropped without a choice.
- Show and hide controls on every password field.
- Cursor pagination (100 per page, `after`/`next`) for the organization member
  list, and a "Load more members" control in the interface.
- A "Who can see what?" section on the response page.
- Code of conduct, issue forms, and a pull request template covering Conventional
  Commits, verification evidence, and synthetic-data-only reporting.

### Changed

- **BREAKING:** the database schema is version 4 (it was 3). Upgrades and data
  transfer are unsupported: recreate the database on a new, empty volume;
  existing accounts and data are not carried over, so everyone registers again.
- **BREAKING:** Compose reads database credentials from files. Replace
  `POSTGRES_PASSWORD`, `ANONCE_MEMBER_DB_PASSWORD`, `ANONCE_ANON_DB_PASSWORD`,
  `DATABASE_URL` and `ANON_DATABASE_URL` with the file paths
  `ANONCE_DB_ADMIN_PASSWORD_FILE`, `ANONCE_MEMBER_DB_PASSWORD_FILE`,
  `ANONCE_ANON_DB_PASSWORD_FILE`, `ANONCE_DATABASE_URL_FILE` and
  `ANONCE_ANON_DATABASE_URL_FILE`. The application accepts `DATABASE_URL_FILE`
  and `ANON_DATABASE_URL_FILE`; the initialization script accepts
  `ANONCE_*_DB_PASSWORD_FILE`. See [operations](docs/operations.md#secrets).
- **BREAKING:** `ANONCE_MAX_RESPONSE_BYTES` must be one of 4096, 16384, 65536,
  262144 or 524288. Encrypted answers are padded to protocol-fixed classes that
  no longer depend on the configured limit.
- The benchmark Compose file no longer publishes its database. Reach it
  through a short-lived loopback forwarder described in
  [publication performance](docs/publication-performance.md).
- The device cache is version 2: opt-in ("Keep this browser unlocked", off by
  default), limited to an exact allowlist of keys, bound to the credential epoch
  and expiring after 12 hours. Sign-out also deletes the account's sealed local
  records.
- Submission lists include `prepared_message` and `signature` so the creator's
  browser verifies each authorization, ignores duplicates and flags responses
  made under an older publication. Pages stop at 4 MiB of ciphertext.
- Passwords are NFC-normalized before key derivation; strict JSON rejects
  invalid UTF-8 and case-variant keys.
- The browser pins the server's identity (deployment ID, CA hash, receipt keys)
  on first use and blocks the app with a fingerprint comparison screen if it
  changes.
- The README was reworked as an open-source project overview, and the documents
  in `docs/` were updated to the current behavior and organized into a book with
  an introduction, getting started guide, HTTP API page and project page.
  It opens with a product banner, a demo video and a four-screenshot tour;
  the video plays on the documentation site's introduction page, and all media
  is stored in `docs/media/`.
- The interface was reworked for consistency. All icons come from one sprite
  and take the surrounding text color; each icon has one meaning, and the same
  action uses the same icon, label and button style on every screen. Pages use
  three content widths. The review form is split into Basics, Responses and
  schedule, and Questions. Member lists are compact on small screens, with
  visible Approve and Revoke labels. Plain words replace "Issued
  authorizations", "Your reviews shown", "No completion recorded here" and
  "Revision".
- The current organization in the header is a link to the Organizations page,
  where the current one has a badge and the others a Switch button; only one of
  the add-member and invite forms is open at a time.
- Failures of a form appear inside that form and are announced; notifications
  are for outcomes that have no form. They sit along the bottom edge, above the
  bottom navigation on small screens, so they never cover the header or main
  navigation. They also take up room at the end of the page, and the window
  scrolls focused controls clear of them and of the bottom navigation, for up to
  three stacked notifications.
- Headings, statistic labels and form section titles have no icons; section
  titles, review tabs and the content they introduce are spaced the same way,
  and separators between review details are spacing, so none is left at the end
  of a line.
- Stylesheets are consolidated by component with shared breakpoints and tokens;
  the catch-all responsive stylesheet and icon filter tokens are gone.
- Receipts record only the UTC day of acceptance (00:00 UTC, still receipt
  version 2). Opening and closing still use exact server time. Older receipts
  keep exact seconds and verify unchanged; the interface shows a UTC date, and
  results and JSON/CSV exports round down to the day.
- Encrypted answers are space-padded to the smallest of the fixed classes 4096,
  16384, 65536, 262144 or 524288 bytes that fits (tag included). The configured
  limit applies to the unpadded response; older unpadded responses still decrypt. The
  size class remains visible.
- A background cleanup runs at startup, about every minute, and after a manual
  close, independent of traffic. It deletes expired challenges, sessions, and
  invites in bounded batches, retries failures on the next pass, and logs only
  a generic step name.
- After a review closes, its issuance rows and matching pending vault objects
  are deleted: promptly after a manual close, otherwise within about a minute.
  Counts, content-key envelopes, submissions, and receipts are kept. Fetching an
  issuance then returns 404 and retrying one returns 410. An exact submission
  retry and receipt lookup still work from the original browser, but an
  unconfirmed response can no longer be recovered from a different browser after
  close. Database row order and transaction IDs can still link an issuance to a
  submission while both exist; see [SECURITY.md](SECURITY.md#security-limitations).
  Reviews already closed are purged the first time the updated server starts.
  The schema version stays 3; existing deployments need no database change.
- Split the browser source into `web/js/{app,crypto,lib,ui}` and `web/styles`,
  with generated bundles in `web/dist` and browser tests in `tests/web`, so test
  files are no longer part of the served web directory. The application facade
  moved from `/app.js` to `/js/app/index.js` (still an internal contract).
  `npm test` now builds the bundles first.
- State in the unsupported-schema errors that database upgrades are unsupported
  and the database must be recreated.
- Align the Dockerfile, CI, and Compose toolchain and base images: Go 1.27.5,
  Node 26.15.0, `golang:1.27.5-alpine3.25`, `node:26.15.0-alpine3.25`, and
  `postgres:19.0-alpine3.25`. Documentation, the benchmark Compose file, and
  third-party notices now match these versions and the current Go modules.
- Clarify database role permissions, the CI Go toolchain version, the source URL
  requirement, and `ANONCE_UI_ARTIFACT_DIR` in the contributor and operations
  documentation. Both UI check scripts write to `anonce-ui` under the system
  temporary directory unless that variable is set.
- Move keyboard focus to the new page's heading when navigating between routes,
  send focus into the "Add by email" and "Invite link" forms when they open,
  and keep a visible focus outline on the mobile bottom navigation.
- Show inline, linked validation text under required multiple-choice questions
  instead of relying only on the browser's default validation message.
- Keep long recovery-phrase words and wide page headings from overflowing
  their layout at narrow screen widths.
- Apply reduced-motion handling where each animation and transition is
  defined instead of only as an override.
- Refresh the web interface: larger small text, clearer input borders, calmer
  secondary buttons, an opaque sticky header, evenly spaced mobile navigation,
  and empty states that explain the next step.
- Show the main navigation only when signed in, and give the sign-in,
  registration, and recovery pages their own guidance and links.
- Mark the current organization, open the creation form directly when there are
  none, and default invite links to expire in seven days.
- Number review questions, show choices only for choice questions, and require
  at least two choices before saving.
- Show published and closed reviews' questions read-only, and open them on
  their responses from the overview.
- Ask for unsaved draft changes to be saved before publishing.
- Offer "Try again" when organizations, reviews, members, responses, or a
  response form fail to load, and a link back to the overview after a response
  is accepted. Loading, empty, and error states share one card layout.
- Set a descriptive page title for each view without including review titles.
- Use one term for each concept: "organization" (not "workspace"),
  "invite link", "response" (not "submission"), "Replace recovery phrase", and
  "Back to overview". The review tab is always "Questions".
- Say what accepting an invitation does (it asks to join and needs approval by
  an owner or admin) and what an invite link allows (one use, until it expires).
  Revoking a member names them and states that content they already received
  stays with them; closing a review states that it cannot be reopened.
- Disable and relabel the control while a request runs when publishing,
  closing, accepting, approving, revoking, exporting, changing a role,
  loading more reviews or responses, signing out, and checking a pending
  response, so repeated clicks cannot resend it. A pending
  response that is still processing shows a status message instead of a timed
  label.
- Explain review schedule and response-limit fields, limit responses per member
  to the protocol range of 1 to 100, and reject a closing time that is not
  after the opening time.
- Show a total that cannot be added up yet as "Not counted yet" in muted text
  with a note that totals need every review loaded, and give member email
  addresses the full row on narrow screens.
- Use the shared spacing, type, radius, layer, and touch-target tokens
  throughout the stylesheet, and merge duplicated rules. The header bar is a
  full-width element around a page-width column instead of a clipped shadow.
- Reject missing or invalid server limits during browser setup instead of
  falling back to built-in defaults, and match the server's 1024-byte prepared
  message limit when reading pending responses.

### Removed

- The plain-environment database secrets in `compose.yaml` and the benchmark
  Compose file's published database port.
- Version 1 device-cache objects, which are treated as absent.

### Fixed

- Text answers are no longer silently cut off at 5,000 characters; responses over
  the configured size limit show an error and keep the typed text.
- Show a newly created invite link in view, focus and select it, with a Copy
  button; nothing is copied until it is used. An invite response without a token
  now reports an error instead of showing a broken link.
- Keep the focused skip link above the sticky header and mobile navigation.
- Keep member role names fully visible in the member list at tablet widths.
- Let browser setup be retried after a failure without reloading the page, and
  share one setup attempt between concurrent requests.
- Explain publishing conflicts and recipient limits, and what to do next.
- Check review titles (300 bytes), descriptions, question text, choices, and
  organization names (200 bytes) against the protocol's UTF-8 byte limits and
  report how far over a value is. The earlier character-count limits rejected
  valid titles and admitted non-English text that the protocol refused.
- Stop review metadata separators from starting a wrapped line, and stop the
  unavailable total from breaking inside a word.
- Document the `publication_conflict`, `recipient_set_conflict`, and
  `recipient_limit` responses and the organization name, prepared message, and
  registration object limits.
- Remove a review question when its Remove button is clicked on its icon or
  its label, not only on the button's edge.
- Save text questions that previously had choices instead of rejecting them.
- Link labels and required markers for questions added after the page loads.
- Stop offering "Close review" on closed reviews and "Save draft" on published
  ones.
- Report a failed organization load on the Organizations page instead of
  showing an empty list.
- Retrying an organization, invite, or member change after a lost reply no
  longer repeats it.
- The replacement recovery phrase is always shown, even after leaving the account
  page, and a password change that completes after navigation no longer reports
  a false failure or redirects.
- "Check status" no longer replaces another page, and keyboard focus is kept
  after member actions, same-page re-renders, and "Load more responses".
- Resumable publication progress survives an expired session or a permission
  rejection.
- Opening a review during a network or server error reports that error instead
  of showing the review as locked.
- Signing out succeeds when the session has already ended.
- A failed account recovery no longer leaves the browser signed in.
- Database read errors no longer return partial lists of memberships, members,
  vault objects, or submissions.

### Security

- Issuance no longer takes row locks on identity rows. The two foreign keys that
  wrote transaction IDs onto those rows were replaced by lock-free existence
  triggers plus delete and truncate guards on accounts and memberships (see
  [architecture](docs/architecture.md#identity-rows-and-lock-free-parent-checks)).
  When a review closes, its submissions are copied out, deleted and re-inserted
  ordered by token hash (fresh TOAST chunks, unrelated physical order, one new
  transaction ID), its issuer key is cleared and affected tables are vacuumed
  with `FREEZE`. Dumps, WAL, backups and replicas from before the purge, and the
  client's own account-side vault writes, keep their original order metadata.
  Newly saved receipts remain browser-only. The scrub has an independent,
  bounded budget, not a maximum-volume completion guarantee.
- Recently successful account/client pairs bypass the account-wide login
  window; new clients remain exposed to account-wide lockout. Recognition is
  bounded and ephemeral, subject to expiry, eviction, restart and shared-network
  tradeoffs. Vault quota accounting sums generated stored object sizes.
- Device-cache expiry cleanup runs during restore, not proactively before a
  session. Padding classes are enforced by the browser; the server checks
  ciphertext length bounds rather than class membership.
- Per-client and per-account rate limits (login failures, registration, public
  and member routes), a concurrency bound without client keys on anonymous
  routes, vault and organization quotas, and database statement, lock and idle
  timeouts that return `503 server_busy`. Login attempts are reserved before
  verification and refunded unless they fail with `401`, and a failed login
  consumes its challenge. Anonymous request bodies are read under a 5-second
  deadline (`408 request_timeout`) before a concurrency slot is taken. The vault
  byte quota applies to updates. Review creation checks and spends its challenge
  before RSA key generation, which is limited to two at a time; invite tokens
  bind the expiry; the operations cache keeps a UTC date, not a timestamp. The proxy passes `X-Anonce-Client-IP`
  on non-anonymous routes only.
- The anonymous database role has column-level grants only, and startup fails if
  it can read submission ciphertext. The membership CA certificate must match
  the sealed CA key at startup. Cached operation results no longer hold client
  ciphertext or invite tokens, and are deleted after 30 days.
- The proxy also strips `Cookie` and `Authorization` on `/api/public/*`.
- Images are pinned by digest, GitHub Actions by commit, and checkouts do not
  persist credentials. npm installs run without lifecycle scripts, and the
  Alpine image takes current package updates. `golang.org/x/crypto` is v0.62.0.
- Compose networks isolate the application and database from the Internet; the
  database container drops capabilities and has a read-only root filesystem; the
  application logs are bounded, and PostgreSQL statement and connection logging
  is off.
- The proxy redirects plain HTTP to `https://<host><uri>` without the internal
  port.
- The proxy strips `Forwarded`, `X-Forwarded-For`, `X-Real-IP`,
  `True-Client-IP`, `CF-Connecting-IP`, `X-Client-IP`, `User-Agent`,
  `Accept-Language`, `Referer`, and `Sec-CH-UA*` on every route, and `Cookie`
  and `Authorization` on `/api/anon/*`. The proxy itself still sees client
  addresses.
- A challenge is now deleted in the same transaction as the protected write, so
  a rolled-back request leaves it usable. Resending an identical envelope after
  success fails with 403 `invalid_challenge`; concurrent losers get 409
  `challenge_used`. Retrying a cached operation uses the same `request_id` and
  payload with a new challenge.
- Pre-sign-in endpoints no longer reveal whether an email or account is
  registered: `auth/params`, login challenges, and sign-in return deterministic
  decoys (HMAC under a dedicated derived key) for unknown accounts, and a failed
  sign-in is identical for unknown and wrong-signature cases. Registration still
  returns `email_exists`; see [SECURITY.md](SECURITY.md) for residual limits.
  Database errors on these paths now return server errors, not 404 or 401.
- Sign-in and recovery parameter lookups omit credentials.
- Additional in-memory key material is cleared after use. JavaScript cannot
  guarantee erasure.
- Membership renewal re-checks approval inside its transaction, constant-time
  comparisons are used for secrets, and handler panics return a generic 500
  without request data.

## [0.1.0] - 2026-12-13

### Added

- Opt-in live-browser publication benchmarks with isolated HTTPS/PostgreSQL
  fixtures, bounded traffic checks, and performance interpretation guidance.
- Go/PostgreSQL backend and browser flows for encrypted vaults, recovery,
  organizations, review publication, blind authorizations, anonymous encrypted
  responses, and creator-only decryption/export.
- Browser-side encryption of review titles, descriptions, questions, and drafts.
  Publication delivers content keys to members approved at that time.
- Organization invite links, direct membership by registered email, multiple
  admins, and owner-only admin appointment controls.
- Bundled browser cryptography, versioned protocol/API contracts, and shared
  Go/browser cryptographic test vectors.
- Transactional quota, replay, and idempotency controls with separate member
  and anonymous database roles.
- Docker Compose deployment with Caddy HTTPS, a nonroot application runtime,
  configurable database volumes, and backup guidance.
- Disposable PostgreSQL and container CI checks, browser tests, and weekly
  Dependabot checks with manually reviewed update PRs.
- Deployment-configured corresponding-source links.

### Changed

- Extract browser publication orchestration and strict JSON parsing into focused
  modules; document session-concurrency and retry invariants without changing
  existing browser API contracts.
- Use PostgreSQL 19.0 Alpine for deployment, database CI, and publication benchmarks.
  Existing PostgreSQL 18 data volumes require an unsupported database upgrade;
  disposable deployments must use a fresh volume.
- Require canonical certificate membership IDs before preparing publication.
- Align browser notifications with shared component styles, stack up to three
  messages, and pause dismissal while hovered or keyboard-focused.
- Use explicit button icons and distinguish quiet ghost actions from secondary
  buttons.
- Share recovery-phrase and response-export download handling, allowing browsers
  time to consume files before releasing their temporary URLs.
- Use locally bundled `idb` for encrypted browser storage transactions, preserving
  the existing database format and session-change guards.
- Share review setup/edit field rendering and form-error markup across browser forms.
- Use one Compose file and Caddyfile for local and public deployments, with
  automatic certificate selection by hostname.
- Combine review setup and question building on one page before creating a draft.
- Freeze publication recipients before paged key encryption and bounded envelope
  uploads; finalize complete snapshots atomically.
- Use one current schema with transactional, version-checked initialization.
  Initialization requires an empty database or the current schema; automatic
  upgrades and data transfer are not supported.
- Deliver review-content keys through per-member HPKE envelopes at publication.
  Later-approved members do not receive historical keys; answer decryption stays
  creator-only.
- Use normalized email addresses for registration, sign-in, and recovery.
- Minimize descriptor metadata and restrict review settings and activity counters
  to creators. Operational metadata is not end-to-end encrypted.
- Bind receipt v2 to the encrypted response, deployment, review, descriptor, and
  issuer, with an operator-approved public signing-key ring.
- Improve responsive layouts, keyboard focus, loading feedback, and action
  notifications across account, organization, and review flows.
- Reuse a fresh vault download within each review-list request and load overview
  reviews and pending responses concurrently.
- Gate proxy startup on application readiness and bound graceful shutdown.

### Fixed

- Refresh member identity data before opening published review content, so members
  who join during an unlocked session can use their own publication envelopes.
- Allow live-browser sign-in and registration checks to match required-field labels.
- Ignore stale session and workspace requests after logout or organization changes.
- Enforce review creation roles under the organization lock, including retries
  after demotion.
- Preserve committed credential changes when automatic sign-in fails, and warn
  before discarding unacknowledged recovery words.
- Verify receipt context before cached acceptance or result decryption and load
  public verification keys on direct visits.
- Handle response timestamps and unreadable encrypted responses in results/exports.
- Preserve issuance retry bytes restored from PostgreSQL JSONB and count only
  committed responses.

### Security

- Build and test with Go 1.27.4, including the standard-library fix for
  CVE-2026-97054.
- Use the upstream PostgreSQL 19.0 Alpine image;
  unresolved upstream component advisories remain.
- Refresh the application image's OpenSSL libraries to Alpine's fixed
  `3.5.10-r0` packages without modifying third-party service images.
- Bind in-flight registration, review mutations, encrypted response persistence,
  and decrypted review/result operations to their originating browser session;
  discard stale renders, exports, and submission feedback after logout or navigation.
- Separate authenticated-member request capacity from public and anonymous traffic
  without adding identifying tracking to anonymous endpoints.
- Reject unsafe server master-key files and bound key-material reads.
- Pad authenticated issuance pending objects to a fixed plaintext size to prevent
  direct response-length linkage for new objects. Previously retained objects,
  timing correlation, and other [trust limitations](SECURITY.md) remain out of scope.
- Raise review limits to 500 questions, 512 KiB of plaintext, and 64 KiB
  descriptions; expose bounded operator-configurable limits to browser validation.
- Increase descriptor and response ceilings to 768 KiB and 512 KiB, with
  consistent 1 MiB pending padding and anonymous request bounds.
- Pin compact pending recovery records to public descriptor hashes; remote
  recovery requires the immutable descriptor to remain available. Schema version
  3 requires a fresh pre-release database; existing data is not migrated.

[Unreleased]: https://github.com/mandipnotroot/anonce-platform/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/mandipnotroot/anonce-platform/releases/tag/v0.1.0
