<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Changelog

- Notable changes follow [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).
- Releases follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- Code of conduct, issue forms, and a pull request template covering Conventional
  Commits, verification evidence, and synthetic-data-only reporting.

### Changed

- Align the Dockerfile, CI, and Compose toolchain and base images: Go 1.27.5,
  Node 26.15.0, `golang:1.27.5-alpine3.25`, `node:26.15.0-alpine3.25`, and
  `postgres:19.0-alpine3.25`.
- Move keyboard focus to the new page's heading when navigating between routes,
  send focus into the "Add by email" and "Invite link" forms when they open,
  and keep a visible focus outline on the mobile bottom navigation.
- Show inline, linked validation text under required multiple-choice questions
  instead of relying only on the browser's default validation message.
- Keep long recovery-phrase words and wide page headings from overflowing
  their layout at narrow screen widths.
- Replace the response-loading placeholder with one closer to the size of the
  content it precedes, and apply reduced-motion handling where each animation
  is defined instead of only as an override.
- Keep a nested review question's padding one spacing step below its
  surrounding card at both desktop and mobile widths.
- Refresh the web interface: larger small text, clearer input borders, calmer
  secondary buttons, an opaque sticky header, evenly spaced mobile navigation,
  and empty states that explain the next step.
- Show workspace navigation only when signed in, and give the sign-in,
  registration, and recovery pages their own guidance and links.
- Mark the current organization, open the creation form directly when there are
  none, and default invite links to expire in seven days.
- Number review questions, show choices only for choice questions, and require
  at least two choices before saving.
- Show published and closed reviews' questions read-only, and open them on
  their responses from the overview.
- Ask for unsaved draft changes to be saved before publishing.
- Offer "Try again" when organizations, reviews, or a response form fail to
  load, and a link back to the overview after a response is accepted.
- Set a descriptive page title for each view without including review titles.

### Fixed

- Hide an icon image that fails to load instead of leaving a broken-image
  glyph, keeping its reserved space so surrounding button and label text
  does not shift.
- Remove a review question when its trash icon is clicked, not only the button
  area around the icon.
- Save text questions that previously had choices instead of rejecting them.
- Link labels and required markers for questions added after the page loads.
- Stop offering "Close review" on closed reviews and "Save draft" on published
  ones.
- Report a failed organization load on the Organizations page instead of
  showing an empty list.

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

[0.1.0]: https://github.com/mandipnotroot/anonce-platform/releases/tag/v0.1.0
