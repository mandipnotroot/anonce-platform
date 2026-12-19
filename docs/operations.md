<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Operations

For a complete local setup with Caddy-issued HTTPS, start with the
[quickstart](getting-started.md). This page
covers configuration, public domains, troubleshooting, and optional backups.

| Prerequisite    | Contract                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| Runtime         | Docker Compose v2 or later; PostgreSQL `19.0-alpine3.25`; build toolchains are pinned in `docker/Dockerfile` |
| Public ingress  | DNS for one domain; inbound TCP 80/443; optionally allow UDP 443 for HTTP/3                                  |
| Published ports | Compose publishes TCP 80/443 and UDP 443 through Caddy only                                                  |
| User flows      | Browser-only, same-origin HTTPS                                                                              |

## Service ownership

- Docker Compose v2 is the supported container deployment entry point.
- Build and proxy configuration lives in `docker/`: `Dockerfile` and `Caddyfile`.
  The deployment `compose.yaml` and `.dockerignore` stay at the repository
  root; image builds use that root as their context.
- PostgreSQL and Caddy service code is maintained upstream.
- This project maintains the application, Compose configuration, database role
  initialization, Caddy configuration, image pins, and minimal deployment wrappers.
- PostgreSQL uses the upstream image. Its Compose wrapper checks for nonempty
  initialization scripts before invoking the upstream entrypoint, which it
  starts with fixed logging and commit-timestamp settings (see
  [runtime boundaries](#persistent-state-and-runtime-boundaries)).
- Every image in `compose.yaml` and `docker/Dockerfile` is pinned as
  `tag@sha256:<digest>`. Dependabot proposes tag and digest updates; the
  PostgreSQL image used by the CI database job is pinned by hand.
- The Caddy image derives from the pinned upstream image without source patches.
  It only adjusts volume ownership and removes the low-port file capability to
  support the non-root runtime described below.
- Operators review security advisories, validate image updates, and maintain
  deployment security and backups.

## Deployment contracts

- PostgreSQL 19 uses backend-owned initialization scripts in `db/init` by default; `ANONCE_DB_INIT_DIR` can override that directory.
- Before startup, confirm it contains nonempty reviewed scripts, not an empty placeholder.
- They must create distinct member and anonymous login roles using the supplied role passwords (read from files; see [secrets](#secrets)), with `NOSUPERUSER`, `NOCREATEDB`, and `NOCREATEROLE`. Only the member role is granted `CREATE` on the database and on schema `public`.
- Restrict anonymous grants to its contract; no membership tables. The member URL names the member role, never `anonce_admin`; the anonymous URL names the restricted anonymous role.
- The anonymous role has column-level `SELECT` only: on `anon.reviews` the descriptor columns, and on `anon.submissions` `review_id`, `issuer_key_id`, `token_hash` and `receipt`. Startup fails if it holds table-wide `SELECT` or `SELECT` on `ciphertext`, or can use the `member` schema.
- Initialization runs only on empty volumes.
- Backend installs the current `db/schema.sql` in one transaction, guarded by an
  advisory lock. A schema-version marker makes repeated startup a no-op.
- The current schema version is 4. Initialization accepts an empty database or
  the current schema; unsupported schema markers or versions (including 3) are rejected, not modified.
  **Database upgrades and data transfer are unsupported: a version 3 deployment must be recreated on a new, empty database, and its accounts and data are not carried over.**
  Use a new, unused `ANONCE_DB_VOLUME` for a fresh database.
  Preserve existing volumes and backups if their data matters.
- The role names are `anonce_member` and `anonce_anon`. The initialization script reads their passwords from `ANONCE_MEMBER_DB_PASSWORD_FILE` and `ANONCE_ANON_DB_PASSWORD_FILE` (or, when run outside Compose, from `ANONCE_MEMBER_DB_PASSWORD` and `ANONCE_ANON_DB_PASSWORD`; setting both forms is an error). It hands them to `psql` through the environment and `\getenv`, never on a command line.
- Identity rows (`member.accounts`, `member.memberships`) are never deleted; database triggers reject `DELETE` and `TRUNCATE` on them ([architecture](architecture.md#identity-rows-and-lock-free-parent-checks)).
- Confirm actual grants against the backend contract before deployment.

- The binary is `./cmd/anonce`, listens on `ANONCE_ADDR=:8080`, serves `ANONCE_WEB_DIR=/app/web`, and reads `ANONCE_KEY_FILE=/run/secrets/server_key`, `DATABASE_URL_FILE=/run/secrets/database_url` and `ANON_DATABASE_URL_FILE=/run/secrets/anon_database_url`.
- `DATABASE_URL` and `ANON_DATABASE_URL` are also accepted as plain environment variables outside Compose; setting a plain variable together with its `_FILE` form is an error. A `_FILE` target must be a regular file of at most 4096 bytes; one trailing newline is trimmed.
- That file contains the unpadded base64url encoding of exactly 32 random bytes for the server ChaCha master key, not client keys.
- Backend must set member cookies with Path=/api/member and strict security headers, including a self-only CSP permitting `wasm-unsafe-eval` where necessary, never general `unsafe-eval`.
- Browser build uses `scripts/build.mjs` to bundle cryptography and IndexedDB
  integration locally, retaining the vanilla app/API/UI files. No browser
  dependency is loaded from a CDN.

<a id="first-setup-review-deployment-prerequisites-first"></a>

## First setup

### Configuration

For local setup, the [getting started guide](getting-started.md#quickstart-disposable-local-https) generates `.env` with matching credentials. For
manual configuration, copy `.env.example` to `.env` and set the required values
below. Use three distinct database passwords and URL-encode passwords in role
URLs. Optional values may remain blank; keep the default init path unless you
intend to supply different reviewed initialization scripts.

| Variable                                                         | Required / default                                           | Purpose                                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `ANONCE_DOMAIN`                                                  | Required; e.g. `anonce.local` or `feedback.example.org`      | Hostname only; Compose derives `ANONCE_ORIGIN=https://<host>`                       |
| `ANONCE_SOURCE_URL`                                              | Required                                                     | Exact complete corresponding deployed source                                        |
| `ANONCE_DB_ADMIN_PASSWORD_FILE`                                  | Required; example `./secrets/db_admin_password`              | Host file holding the database administrator password                               |
| `ANONCE_MEMBER_DB_PASSWORD_FILE`, `ANONCE_ANON_DB_PASSWORD_FILE` | Required; examples under `./secrets/`                        | Host files holding the distinct member and anonymous role passwords                 |
| `ANONCE_DATABASE_URL_FILE`, `ANONCE_ANON_DATABASE_URL_FILE`      | Required; examples under `./secrets/`                        | Host files holding the matching member and anonymous URLs; percent-encode passwords |
| `ANONCE_DB_INIT_DIR`                                             | Default `./db/init`                                          | Reviewed nonempty initialization scripts                                            |
| `ANONCE_DB_VOLUME`                                               | Optional; `<Compose project>_pgdata`                         | Persistent database volume; a new unused name initializes empty data                |
| `ANONCE_SERVER_KEY_FILE`                                         | Required; example `./secrets/server_key`                     | Host master-key file                                                                |
| `ANONCE_RECEIPT_TRUST_FILE`                                      | Optional; empty                                              | Container path to separately mounted public trust document                          |
| `ANONCE_ADDR`, `ANONCE_WEB_DIR`, `ANONCE_KEY_FILE`               | Compose fixes `:8080`, `/app/web`, `/run/secrets/server_key` | Internal runtime settings, not `.env` overrides in this Compose file                |

The `*_FILE` variables are host paths consumed by Compose, which mounts each file as a
Compose secret (`db_admin_password`, `db_member_password`, `db_anon_password`,
`database_url`, `anon_database_url`, `server_key`). Earlier plain variables
(`POSTGRES_PASSWORD`, `ANONCE_MEMBER_DB_PASSWORD`, `ANONCE_ANON_DB_PASSWORD`,
`DATABASE_URL`, `ANON_DATABASE_URL`) are no longer read by `compose.yaml`; unlike
environment variables, secret files do not appear in `docker inspect`.

#### Secrets

- Each file holds one value; a single trailing newline is allowed. Keep them in a
  directory only the operator can enter (`chmod 700 secrets`) and never commit them.
- The database container reads the three password files as the `postgres` user
  (UID 70) and the app reads the URL files as UID 65532, so those five files
  need mode `0444` inside that private directory. Compose bind secrets do not
  reliably implement `uid` or `mode`. The server key keeps its stricter rules
  (see [server key](#server-key)).
- The URL files must use the matching role and password, for example
  `postgres://anonce_member:ENCODED_PASSWORD@db:5432/anonce?sslmode=disable`.
- `sslmode=disable` is acceptable only because the database sits on an internal
  Compose network shared with the app alone; traffic is plaintext on that network
  and visible to a privileged host user. An external or shared database must use
  `sslmode=verify-full` and its own transport protection; the application does not
  check `sslmode`.

### Review and response limits

- Limits are optional; the browser receives effective values from `/api/public/config`.
- Text and JSON limits measure UTF-8 bytes, not characters. Response limits include
  the 16-byte authentication tag, before base64url encoding. The browser checks
  `ANONCE_MAX_RESPONSE_BYTES` against the unpadded response, and the server rejects
  any ciphertext over it. Encrypted answers are padded to the smallest of the fixed classes 4096, 16384, 65536, 262144 and 524288 bytes that holds them ([protocol](protocol.md#response-encryption-and-receipts)).

| Variable                       | Default / maximum | Minimum |
| ------------------------------ | ----------------: | ------: |
| `ANONCE_MAX_QUESTIONS`         |               500 |       1 |
| `ANONCE_MAX_REVIEW_BYTES`      |            524288 |    1024 |
| `ANONCE_MAX_DESCRIPTION_BYTES` |             65536 |       1 |
| `ANONCE_MAX_RESPONSE_BYTES`    |            524288 |    4096 |

- `ANONCE_MAX_RESPONSE_BYTES` must be exactly one of 4096, 16384, 65536, 262144 or 524288; other values fail startup.
- Only reductions within these protocol ceilings are supported. Description bytes
  must not exceed review bytes. Invalid settings fail startup before database access.
- Omit a setting to use its default; empty or malformed values are invalid.
- Question labels remain capped at 2000 bytes; each question permits at most 100
  choices with 1000-byte labels. The aggregate review limit still applies.
- Dependent protocol ceilings are fixed: descriptors 768 KiB, anonymous/public API
  bodies 1 MiB, and authenticated pending plaintext padding exactly 1 MiB.
- Lowering limits can prevent updates or new submissions using existing larger
  objects. Coordinate changes with active reviews and outstanding retries.

### Server key

Generate the server key locally with Python 3, only for a new deployment. This
command refuses to overwrite an existing key. Never regenerate the key when
restarting or restoring a deployment.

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
```

On a rootful Linux Docker host, provision the generated file explicitly:

```sh
sudo chown 65532:65532 secrets/server_key
sudo chmod 0400 secrets/server_key
```

- The earlier `umask 077` alone leaves the key owned by the operator and unreadable to container UID 65532.
- Compose bind secrets do not reliably implement `uid` or `mode`.
- For rootless/user-namespace Docker, map ownership to the corresponding host UID and verify readability before startup; do not use world-readable modes.

- Preserve any existing key: never regenerate it during upgrades.
- Startup opens the key without following a final-component symlink and requires a regular file owned by the effective runtime UID, with no group or other permission bits.
- The loader bounds input to 4096 bytes and requires a canonical base64url-encoded 32-byte key after trimming surrounding whitespace.
- Keep parent directories trusted; the loader does not reject symlinks in parent components.
- The proxy image removes its unnecessary low-port file capability and sets
  /data and /config ownership to UID/GID 1000 at build time,
  so fresh named volumes inherit writable ownership without a root runtime.
- Existing root-owned volumes require an explicit offline ownership migration;
  rebuilding alone does not change existing volume ownership.
- Set `ANONCE_SOURCE_URL` to publicly accessible complete corresponding source for the exact deployed version, including modifications and build instructions, to satisfy AGPL network-source obligations.
- The repository URL alone is insufficient if it does not contain the deployed version.
- The browser displays this URL on desktop and mobile; verify that it supplies
  the required source.

### Start the deployment

Use the same Compose file and Caddyfile for development and public deployment.
After configuring `.env` and key permissions above, select `ANONCE_DOMAIN`:

- Local: use `anonce.local` and map it to the Docker host on each client.
- Public: use a publicly resolvable domain, configure its DNS to reach the host,
  and permit inbound TCP 80/443.
- Caddy automatically uses its local CA for `.local` names and localhost, and
  public certificate automation for eligible public domains. No TLS mode flag
  or separate configuration file is needed.
- **Published ports bind all interfaces by default, not just loopback.**
  Restrict host firewall access before starting, especially for local testing.

```sh
docker compose config --quiet
docker compose up -d --build
```

#### Trust local HTTPS

Caddy's `.local` and localhost certificates are issued by its local CA, not a
publicly trusted CA. The container cannot install that trust on clients.

1. Map `anonce.local` to the Docker host on each client: use `127.0.0.1` on the
   host itself, or the host's LAN address on another device. On Linux/macOS edit
   `/etc/hosts`; on Windows edit `C:\Windows\System32\drivers\etc\hosts` as an
   administrator.
2. After Caddy starts, export only its public root certificate. The pinned Caddy
   image uses `XDG_DATA_HOME=/data`, and Compose persists it in `caddy_data`:

   ```sh
   mkdir -p secrets
   docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./secrets/anonce-local-ca.crt
   ```

   If the certificate is not present yet, wait for Caddy to finish starting and
   retry. Never copy `root.key` or the entire volume. For another client, transfer
   only this certificate and confirm its SHA-256 fingerprint through a trusted
   operator channel before importing:

   ```sh
   openssl x509 -in ./secrets/anonce-local-ca.crt -noout -fingerprint -sha256
   ```

3. On Debian/Ubuntu, install the CA in the system trust store:

   ```sh
   sudo install -m 0644 ./secrets/anonce-local-ca.crt /usr/local/share/ca-certificates/anonce-local-ca.crt
   sudo update-ca-certificates
   curl --fail --silent --show-error https://anonce.local/readyz
   ```

   On macOS, import the certificate into the System keychain and trust it for SSL.
   On Windows, import it into Trusted Root Certification Authorities. Browsers
   with separate certificate stores also need a CA import. Restart the browser
   and check that `https://anonce.local` opens without a certificate warning.
   A warning bypass is not a substitute for trusted HTTPS and the secure context
   required by browser cryptography.

4. Remove CA trust when finished. On Debian/Ubuntu:

   ```sh
   sudo rm /usr/local/share/ca-certificates/anonce-local-ca.crt
   sudo update-ca-certificates
   ```

   Also remove any browser-specific import or OS keychain entry. Trusting this
   CA trusts certificates it issues; install only a CA you control or trust.

#### Stop and restart

```sh
docker compose down
docker compose up -d
```

`down` stops the stack without deleting its named volumes. Use the same directory
and Compose project for restart, and retain `.env` and the server key. Do not use
`down -v` unless you intend to delete the deployment's database and TLS state.

#### Persistent state and runtime boundaries

- Keep the same Compose project name to preserve Caddy's TLS volumes.
  Use the same project selection for every command; a changed hostname does not
  require a new project.
- A new unused `ANONCE_DB_VOLUME` initializes an empty database; rebuilding does not reset data.
- Before switching volumes, build images, stop writes, and take a protected backup.
- Preserve the previous image, volume, and matching server key for rollback.
- Do not delete the old volume or run `down -v`.

- The local image/runtime checks do not establish public DNS, certificate issuance,
  or production Compose deployment success.
- Caddy terminates same-origin TLS; only Caddy publishes ports.
- Plain HTTP on port 80 is answered by an explicit permanent redirect to `https://<host><uri>`, without the internal port. The proxy listens on 8080/8443 inside the container, so Caddy's automatic redirect would otherwise name the wrong port.
- Compose uses three networks: `public` (Caddy only, with outbound access), `app` (internal; Caddy and the app) and `database` (internal; the app and PostgreSQL). Only Caddy can reach the Internet; the app and database have no route out.
- All services drop every Linux capability and set `no-new-privileges`. All three use a read-only root filesystem; the app gets a `/tmp` tmpfs and the database tmpfs for `/tmp` and `/var/run/postgresql`.
- Compose waits for application readiness before starting Caddy.
- The application readiness probe checks both database roles; an unhealthy status after startup does not automatically restart the container or stop Caddy.
- Compose allows 30 seconds for application shutdown, including its 15-second HTTP drain.
- Caddy strips these headers on every route: `Forwarded`, `X-Forwarded-For`, `X-Real-IP`, `True-Client-IP`, `CF-Connecting-IP`, `X-Client-IP`, `User-Agent`, `Accept-Language`, `Referer`, and `Sec-CH-UA*`. It also strips `Cookie` and `Authorization` on `/api/anon/*` and `/api/public/*`.
- Caddy sets `X-Anonce-Client-IP` to the connecting address on every route except `/api/anon/*`, replacing any client-supplied value; on `/api/anon/*` it removes the header. The backend uses the value only as an in-memory rate-limit key (see [rate limits](#rate-limits-quotas-and-timeouts)). If you place another proxy in front of Caddy, the header carries that proxy's address.
- Caddy itself still sees client addresses; the backend ignores transport identity and every other identity header.
- Logging: Caddy and PostgreSQL logs are discarded, because TLS errors and constraint details can carry addresses or email values. The app uses Docker's `json-file` driver limited to 1 MiB × 3 files; its log lines are generic (a recovered panic returns a fixed `500` without request data, `net/http` server error lines are replaced by a fixed generic line, and cleanup failures name only the step). PostgreSQL runs with statement, parameter, connection and commit-timestamp logging off.
- Do not add access logs, request tracing, or identifying database statement logs. For an external database, apply equivalent settings yourself: `log_statement=none`, `log_min_error_statement=panic`, `log_error_verbosity=terse`, `log_parameter_max_length=0`, `log_parameter_max_length_on_error=0`, `log_connections=off`, `log_disconnections=off`, `log_lock_waits=off`, `log_autovacuum_min_duration=-1` and `track_commit_timestamp=off`.
- The host/network can still observe timing and addresses; this is not protection
  against malicious served code or traffic correlation.

### Rate limits, quotas and timeouts

- Limits are per process and in memory; running several app instances multiplies each budget. The client key is a truncated HMAC of the `X-Anonce-Client-IP` value (IPv6 reduced to its /64) under a random per-process key; it is never logged or stored, and a missing or invalid header shares one `unknown` key. Counters use a fixed-size hashed array without eviction; collisions can make limits stricter.
- A recently successful account/client pair bypasses only the account-wide login window, not the pair or client limits. Recognition lasts 12 hours, is bounded to 65,536 pairs and can disappear on expiry, eviction or restart. New clients remain subject to account-wide lockout caused by other clients' failures. Shared networks can share recognition and rate limits; a changed network can lose recognition.
- The vault byte quota sums the stored generated `object_bytes` values (`octet_length(object::text)`), including on updates.
- Fixed one-minute windows unless noted. Exceeding one returns `429 rate_limited` with `Retry-After`.

| Window         | Key                                   | Budget                                           | Applies to                                                                                                                                                     |
| -------------- | ------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client         | Client key                            | 1200/min                                         | Every non-anonymous `/api` request, charged before session lookup or body parse                                                                                |
| Public client  | Client key                            | 300/min                                          | `/api/public/*`, `auth/params`, pre-session challenges, login, registration                                                                                    |
| Registration   | Client key                            | 5/hour                                           | `POST /api/member/register`                                                                                                                                    |
| Account        | Session account                       | 600/min                                          | Session-eligible member routes                                                                                                                                 |
| Login failures | Account and client key; account alone | 10 and 100 failures per 15 minutes               | `POST /api/member/session`; the attempt is reserved before the signature check and refunded unless the login fails with `401`; unknown accounts count the same |
| Anonymous      | None                                  | 5 s body deadline; 32 in flight; waits up to 2 s | `/api/anon/*`; `408 request_timeout`, then `503 server_busy`                                                                                                   |

- A failed login also consumes its challenge, so one challenge allows one guess.
- Anonymous routes never receive a client key and have no time window or shared per-client budget. Each request body is read under a 5-second deadline (`408 request_timeout`) before a concurrency slot is taken, so slow clients do not hold slots; only the concurrency bound then applies. The `503` therefore reveals aggregate load.
- Quotas return `409`: vault objects per account 2,000 and 256 MiB (`account_storage_limit`); organizations owned per account 20 (`account_org_limit`); reviews per organization 1,000 (`org_review_limit`); drafts per account per organization 50 (`org_draft_limit`); unexpired invites per organization 100 (`org_invite_limit`); pending memberships per organization 1,000 (`org_pending_limit`); non-revoked memberships per organization 100,000 (`org_member_limit`). The vault quota applies to object updates as well as creations; it is soft under concurrent issuance, and the pending-membership limit is approximate.
- Review creation runs its authorization, replay and quota checks and spends its single-use challenge before any RSA key is generated. At most 2 issuer keys are generated at a time per process; when no slot frees within 2 seconds the request returns `503 server_busy`. A retry after a failed generation must be signed with a new challenge.
- Invite tokens are derived from the account, request, organization and expiry, so a replay with a different expiry yields a different token.
- Database sessions use `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` of 15 s, 5 s and 15 s (member pool) and 5 s, 2 s and 5 s (anonymous pool). Timeout and lock-wait errors return `503 server_busy` with `Retry-After: 2`; the purge's `VACUUM` runs with a 5-minute statement timeout.

### Background cleanup

- The application cleans up at startup, about every minute, and after a manual review close, independent of traffic.
- Each pass deletes, in bounded batches:
  - expired authentication challenges (five-minute lifetime, no grace), sessions, and invites;
  - issuance rows and matching pending vault objects of closed reviews ([architecture](architecture.md#issuance-purge-after-close));
  - cached operation results older than 30 days (`created_at` is a UTC date, so retention is counted in whole days).
- After issuance rows are gone, a closed review's submission rows are copied to a temporary table, deleted and re-inserted ordered by `token_hash` in one transaction, and its issuer private key is cleared. The tables are then vacuumed with `VACUUM (FREEZE)`. The pending-vacuum flag is process-local: after a restart, autovacuum is the only backstop for a vacuum that has not run yet.
- A failed step is retried on the next pass. The log line names only the step (for example `cleanup step failed: purge`), never row values.
- Leftovers beyond a pass's bounds are taken by later passes.

## Troubleshooting

- Use the same Compose project selection as startup.
- Never print resolved secret configuration or attach keys, dumps, or credentials to reports.

| Symptom                             | Safe check / action                                                                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Compose rejects configuration       | Run `docker compose config --quiet`; compare required variable names with `.env.example`, not a shared resolved-config dump         |
| App or database cannot read secrets | Check that each `*_FILE` path exists and is a readable regular file (mode `0444` in a private directory, see [secrets](#secrets))   |
| Database initialization rejected    | Confirm the configured init directory contains reviewed nonempty scripts; initialization only runs on an empty volume               |
| Changed role password has no effect | Existing volumes do not rerun initialization; do not delete data to fix credentials                                                 |
| App fails to read key               | Check runtime UID mapping, regular-file ownership and mode `0400`; never fix with world-readable permissions                        |
| Local HTTPS untrusted/unreachable   | Check hosts mapping, firewall, published ports and verified local CA trust; do not disable public TLS validation                    |
| Proxy cannot write existing volumes | Check `/data` and `/config` ownership offline; rebuilding does not change existing root-owned volumes                               |
| Services not ready                  | Run `docker compose ps`; check database health, matching role URLs, configured origin and key access without exposing secret values |

## Backup and restore

These procedures are optional for disposable local use; use them to preserve
data you need. PostgreSQL 19 mounts `pgdata` at `/var/lib/postgresql`.

- Existing PostgreSQL 18 data volumes are not compatible with PostgreSQL 19.
  Database upgrades are unsupported; use a fresh volume for a disposable deployment.
  Never delete an existing volume containing data you need.

Use the same Compose project selection as startup in every command below.
`anonce_admin` is the operator dump/restore role, not either runtime connection.

- Validate disposable restores against the backup using table counts and sorted
  SHA-256 row digests, including ciphertext and receipts.
- A local restore alone does not establish encrypted off-host backup handling or
  production disaster recovery.

- Stop writes (`docker compose stop app`) for a coordinated backup.
- With restrictive local permissions, dump the database:

```sh
docker compose stop app
umask 077
docker compose exec -T db pg_dump -U anonce_admin -d anonce -Fc > anonce.dump
```

- Encrypt backups before off-host storage; restrict access and retention.
- Backups, WAL, and not-yet-vacuumed storage can retain rows that cleanup has deleted, including issuance rows; apply the same retention and access limits.
- Back up the server key separately in encrypted storage: database-only recovery is not sufficient.
- Preserve role initialization/configuration securely, too.
- Never commit dumps or secrets.
- Test restores on an isolated environment with no public ingress, using matching roles and the matching key:

```sh
docker compose exec -T db pg_restore -U anonce_admin -d anonce --exit-on-error < anonce.dump
```

- Restore into a fresh initialized database, not over live data.
- Restore only a backup matching the current schema version (4); startup does not upgrade it.
- Verify grants, integrity, schema version, and application behavior before reopening access.

### Key continuity and rotation limits

- Restore the database and its matching server master key together.
- Preserve the deployment ID, membership CA public key, and receipt public key identity across restart and restore; verify that existing encrypted issuer keys still open.
- Table counts alone do not establish signing-key continuity or recoverability.

- Replacing the master-key file is not a rotation procedure: existing server and issuer private keys are encrypted under keys derived from that master key and deployment ID.
- A future master-key rotation must re-encrypt every affected key transactionally, retain public identities, and include a tested recovery plan.
- No automatic master-key rotation or production backup validation is provided.

### Receipt verification keys

- Without additional configuration, public configuration publishes only the current receipt public key.
- To retain verification of receipts signed by an explicitly approved historical key, set `ANONCE_RECEIPT_TRUST_FILE` to a bounded operator-controlled public trust document using the schema in [protocol.md](protocol.md).
- The document must include the deployment's current key and matching deployment ID.
- The loader accepts at most 1 MiB, requires a regular file owned by root or the effective service UID, rejects final-component symlinks, and rejects group/world write permission.
- Historical keys come from this file, not from database rows or receipt-supplied fields.
- This is verification-key configuration, not a signing-key rotation command.

- For optional Compose trust configuration, add a read-only bind mount to the
  `app` service in an operator-owned Compose override and set the variable to
  that container path. Setting the variable alone does not mount the file.
- Apply that override consistently to all Compose commands. It is separate from
  the shared local/public TLS configuration.
- Do not mount a private-key directory.
- Keep the file and its parent directories protected from untrusted writes.
- Distribute trust documents through an independently trusted channel; retain trusted copies with receipts.
- Removing a historical key makes its receipts unverifiable with that keyring; do not remove keys casually.
