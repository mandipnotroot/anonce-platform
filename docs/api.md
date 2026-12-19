<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# HTTP API

- The HTTP contract is an OpenAPI 3.1 document: [openapi.yaml](openapi.yaml).
  It describes the implemented Go server, including signed envelopes, challenge
  actions, limits, and error responses.
- Cryptographic formats and signing transcripts are in
  [protocol contracts](protocol.md).

## View the specification

- Read the YAML directly: [openapi.yaml](openapi.yaml).
- Or load the file in any OpenAPI 3.1 viewer, for example Swagger Editor or
  Redoc, from a local copy of the repository or
  [the source file](https://github.com/mandipnotroot/anonce-platform/blob/main/docs/openapi.yaml).

## Conventions worth knowing

- Binary values are canonical unpadded base64url.
- Unsafe methods require the exact configured `Origin` and
  `Content-Type: application/json`; session-bound writes also need
  `X-CSRF-Token`.
- Public and anonymous endpoints reject any nonempty `Cookie` or
  `Authorization` header; browsers must send `credentials: "omit"`.
- All responses set `Cache-Control: no-store`. Per-client and per-account rate
  limits return `429 rate_limited` with `Retry-After`; database timeouts and the
  anonymous concurrency bound return `503 server_busy`; a slow anonymous body
  returns `408 request_timeout`
  ([limits](operations.md#rate-limits-quotas-and-timeouts)).
- No CORS access is promised.
