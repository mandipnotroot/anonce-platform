<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Contributing to Anonce

- Contribute through issues and pull requests at https://github.com/mandipnotroot/anonce-platform.
- Discuss substantial architecture, protocol, dependency, or interface changes before starting work.
- Report vulnerabilities privately through [SECURITY.md](SECURITY.md), not issues.
- Read [AGENTS.md](AGENTS.md) before editing; its architecture, privacy,
  cryptography, interface, documentation, and evidence requirements apply to contributions.
- No specific coding assistant or editor is required.
- Agree shared contracts and disjoint file scopes before parallel work.

## Local setup

1. Fork and clone the repository, then create a branch for your change.
2. Install the Go version declared in `go.mod` and the Node.js version used in
   [CI](.github/workflows/ci.yml). CI and the Dockerfile pin a newer Go patch
   release than the `go.mod` minimum; use that patch release to match them.
3. Run `make browser`, `make test`, and `make vet` for local checks;
   these do not start the application.
4. Follow the [getting started quickstart](docs/getting-started.md#quickstart-disposable-local-https)
   to run a disposable local HTTPS environment.

- Use only synthetic test data.
- Never commit local environment files or keys.

## Dependency updates

Dependabot checks Go modules, npm packages, GitHub Actions, Dockerfile base images,
and Compose images weekly. Update PRs require review and the relevant
[verification checks](#verification-checks); they do not auto-merge.
Keep related toolchain pins, inline CI image tags, and documentation in sync
when reviewing updates.

## Formatting

- Use the Go toolchain declared in `go.mod`.
- Run `npm ci` to install the exact-pinned local Prettier version from
  `package-lock.json`; do not use a global installation.
- The repository Prettier configuration is authoritative for supported files.
- Prettier is development-only; it adds no runtime browser or server dependencies.

| Files                                         | Formatter and policy                                                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Go (`.go`)                                    | `gofmt`, through `make fmt` and `make fmt-check`.                                                                      |
| JavaScript (`.js`, `.mjs`), HTML, CSS         | Local Prettier, with explicit file paths.                                                                              |
| JSON, YAML (`.yaml`, `.yml`), Markdown        | Local Prettier, with explicit file paths.                                                                              |
| PostgreSQL (`.sql`)                           | No automated formatter configured. Preserve surrounding SQL style and transactional schema initialization boundaries.  |
| Shell (`.sh`)                                 | No automated formatter configured. Preserve surrounding shell style; validate syntax with `bash -n path/to/script.sh`. |
| `docker/Caddyfile`                            | Use `caddy fmt` from the project's pinned Caddy image/tool version when changing this file.                            |
| `docker/Dockerfile`, `Makefile`, ignore files | Preserve surrounding style; keep required Make recipe tabs. No automated formatter configured.                         |

Format only the files you change. For example:

```sh
make fmt
make fmt-check
npm run format -- web/js/app/index.js docs/protocol.md
npm run format:check -- web/js/app/index.js docs/protocol.md
```

- Go targets cover tracked Go files; avoid committing unrelated changes if the baseline becomes unformatted.
- Prettier commands require explicit paths. Do not run repository-wide formatting as part of a functional change.
- Do not format generated bundles, dependencies, npm-managed lockfiles, secrets, or local environment files.
- Change source files and regenerate outputs with their build tools.
- CI enforces Go formatting, but not a repository-wide Prettier baseline.
  Run explicit-file Prettier checks for your changes.
- Formatting does not replace syntax validation, tests, or cryptographic verification.

## Documentation site

- The documentation in `docs/` is built with [mdBook](https://rust-lang.github.io/mdBook/) v0.5.4,
  configured in `book.toml`; the page order is `docs/SUMMARY.md`.
- Install that exact version from the
  [official release](https://github.com/rust-lang/mdBook/releases/tag/v0.5.4).
  CI pins the same version and verifies its SHA-256 (see
  [docs.yml](.github/workflows/docs.yml)); update both together.
- Run `make docs` to build into `book/` (ignored by Git) and `make docs-serve` for a local preview.
  The build must finish without warnings.
- The [Docs workflow](.github/workflows/docs.yml) build runs on every pull
  request, on pushes to `main` that change `docs/**`, `book.toml`, or the
  workflow, and on manual dispatch. Only `main` deploys to GitHub Pages; pull
  requests never deploy.
- One-time repository setting: Settings, Pages, Source set to **GitHub Actions**.
  Until it is enabled, the deploy job fails; the build job and pull request checks are unaffected.
- The site URL is https://mandipnotroot.github.io/anonce-platform/.

## Pull requests

- Keep each pull request focused. Describe the problem, change, and known limitations.
- Include exact test commands and results; explain skipped checks.
- For interface changes, include desktop/mobile screenshots and check keyboard navigation.
- Update affected documentation, tests, and the `Unreleased` changelog when behavior changes.
- A maintainer must review changes before merging.

## Standards

Required standards:

- [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)
- [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/)
- [JetBrains modern Go guidelines](https://github.com/JetBrains/go-modern-guidelines),
  limited to the Go version declared by the project.

- Before editing Go, use the `use-modern-go` skill and run its version-aware
  guidance for the files being changed. Install the skill outside the repository;
  do not commit skill files or skill lockfiles.
- The skill is development-only; Go builds and tests do not depend on it.

- Use `type(scope): description` commit subjects (`feat` for features, `fix` for bug fixes).
- Mark breaking changes with `!` or a `BREAKING CHANGE:` footer.
- Keep the changelog human-curated, newest first, with `Unreleased` and applicable
  change categories; date and link releases when releases exist.
- Keep changes focused and documentation honest. Do not claim unperformed tests or security review.
- Update the [OpenAPI contract](docs/openapi.yaml) and [protocol formats](docs/protocol.md)
  when their contracts change.
- Database integration tests skip without their explicit test database environment
  variables; never point them at production data.
- Select the relevant verification checks below for your change.
- Use the [private security reporting process](SECURITY.md) for vulnerabilities.

<a id="verification-and-release-gates"></a>

## Verification checks

- Use the Go version in `go.mod` and the Node.js version pinned in CI.
- Run checks with disposable synthetic data only.
- Record exact commands, exit statuses, relevant results, and skipped checks with
  reasons in the pull request or CI artifacts, not a checked-in execution diary.
- Results apply to the tested revision; historical passes do not validate later changes.

| Check                                | Command                                                          | Preconditions and limits                                                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Go formatting                        | `make fmt-check`                                                 | Checks tracked Go files                                                                                                                                        |
| Web/document formatting              | `npm run format:check -- <changed supported files>`              | Supply explicit paths after formatting                                                                                                                         |
| Go race tests                        | `make test`                                                      | Database tests require both `ANONCE_TEST_DATABASE_URL` and `ANONCE_TEST_ANON_DATABASE_URL`, using distinct member and anonymous roles in a disposable database |
| Go static checks                     | `make vet`                                                       | Does not replace runtime tests                                                                                                                                 |
| Browser modules and interoperability | `make browser`                                                   | Installs pinned dependencies, builds assets, and runs module and Go/browser crypto tests                                                                       |
| Browser storage                      | `npm run test:storage`                                           | Requires Playwright Chromium; uses a disposable browser context and local origin for IndexedDB checks                                                          |
| Mock browser UI                      | `node scripts/ui-check.mjs` and `node scripts/ui-responsive.mjs` | Requires Playwright Chromium; mocked APIs do not validate live backend authorization or accessibility conformance                                              |
| Documentation site                   | `make docs`                                                      | Requires mdBook v0.5.4; must build without warnings, and does not check prose accuracy                                                                         |
| Compose configuration                | `make compose-check`                                             | Requires configured variables; does not start services                                                                                                         |
| Container build                      | `make build`                                                     | Builds images; does not validate deployment                                                                                                                    |
| Live HTTPS browser E2E               | `npm run test:e2e`                                               | Set `ANONCE_E2E_ORIGIN` to an already-running disposable HTTPS deployment                                                                                      |

- Set `ANONCE_UI_ARTIFACT_DIR` to override where the mock browser UI checks write artifacts;
  the default is `anonce-ui` under the system temp directory.
- For a self-signed loopback E2E deployment only, set `ANONCE_E2E_ALLOW_SELF_SIGNED=1`.
  The bypass accepts only `localhost`, `127.0.0.1`, and `[::1]`.
  See [operations](docs/operations.md) for environment setup.
- Skipped database tests are not database or concurrency evidence.
- CI configuration alone is not evidence that a check passed.
- CI's disposable PostgreSQL job uses the repository's role setup script and sets
  `ANONCE_REQUIRE_DATABASE_TESTS=1`: missing either database URL fails tests instead of skipping them.
- Set the same flag for local checks that must include database coverage.
- Schema initialization tests additionally require `ANONCE_TEST_INIT_DATABASE_URL`,
  pointing to a separate disposable database owned by the member role, with the
  anonymous role available. These tests reset its application schemas and version
  tables; never reuse the server integration database or a database containing data
  you need. The required-test flag also fails if this URL is missing.
- The separate container job validates the shared Compose configuration with local and public hostnames and builds
  application and proxy images without publishing or starting the deployment.
- These jobs do not establish a live HTTPS deployment or an independent security audit.

Select focused positive and negative tests for each change:

- Authentication or recovery: check credential/vault revision conflicts,
  challenge replay, session revocation, and concurrent requests.
- Membership or authorization: check organization roles, approval/revocation,
  cross-account access, creator-only decryption, and member content-key delivery.
- Cryptography or storage: check vectors, malformed inputs, context/key
  substitution, receipt verification, key continuity, and browser-only secrets.
- Database or submission handling: check quotas, idempotent retries, closure
  races, rollback, and restart continuity with both restricted database roles.
- Browser flows: exercise affected registration, recovery, publication,
  submission/retry, acceptance, and decrypt/export journeys. Check persistence,
  logout cleanup, keyboard access, and mobile layouts where relevant.
- Deployment or privacy boundaries: check anonymous credential omission,
  identifying-log prevention, HTTPS/cookies/CSP, and runtime key permissions.

Independent security review and backup/restore exercises are optional, not
prerequisites for running the platform or publishing a version. Use
[backup and restore](docs/operations.md#backup-and-restore) when you need to
preserve deployment data. Describe actual check results and limitations; do not
claim an audit or production readiness without evidence.

- Keep trust assumptions and product limitations in [SECURITY.md](SECURITY.md),
  [architecture](docs/architecture.md), and the [protocol](docs/protocol.md).
- Original contributions are accepted under **AGPL-3.0-only** and must include appropriate SPDX notices.
- Preserve third-party licensing and update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
  when dependencies change.
- Do not add secrets or identifying submission data.
- Preserve other contributors' work and never force-push shared history.
