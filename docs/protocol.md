<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Protocol contracts

- Normative formats; implementation and verification status are separate.
- HTTP fields and endpoints are defined in [openapi.yaml](openapi.yaml); system trust boundaries are in [architecture.md](architecture.md).

## Encoding

| Value                                                   | Encoding                                                                          |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Binary JSON fields                                      | Canonical unpadded base64url                                                      |
| Random object/account/review IDs                        | 16 bytes                                                                          |
| Deployment IDs, hashes, challenge nonces, token serials | 32 bytes                                                                          |
| Revisions, credential epochs, timestamps                | Decimal JSON strings; unsigned U64BE in transcripts. Timestamps use Unix seconds. |
| Raw Ed25519/X25519 public keys                          | 32 bytes                                                                          |
| Ed25519 signatures                                      | 64 bytes                                                                          |
| Certificates / RSA public keys                          | DER X.509 / DER SubjectPublicKeyInfo                                              |
| ChaCha20-Poly1305 nonces / tags                         | 12 bytes / 16 bytes                                                               |

- Reject invalid lengths, noncanonical encodings, invalid UTF-8, duplicate or unknown JSON fields, and trailing JSON values.
- Strict JSON also rejects, at every depth, an object key that matches a destination field only case-insensitively (for example `Review_ID`), so Go and browser parsers accept the same documents.
- Trailing JSON whitespace is allowed.

- Define `E(label,...fields)` as `ASCII("ANONCE") || 0x01 || U16BE(label byte length) || ASCII(label) || U16BE(field count) || concat(U32BE(field length) || field)`.
- Fields are bytes; textual fields use UTF-8, integers use U64BE.
- SHA-256 is the application hash; HKDF is HKDF-SHA-256 with 32-byte output unless stated otherwise.

## Challenges and credentials

- Authenticated mutation envelope: `{payload: base64url(exact JSON bytes), proof: {challenge_id,password_sig?,recovery_sig?,membership_sig?,new_password_sig?,new_recovery_sig?}}`. `payload_hash = SHA256(exact payload bytes)`; never reserialize before hashing.
- Sign:

`E('challenge',deployment_id,UTF8(origin),account_id,challenge_id,UTF8(action),U64(credential_epoch),payload_hash,nonce,U64(expires_at))`.

| Challenge rule  | Behavior                                                                    |
| --------------- | --------------------------------------------------------------------------- |
| Origin          | Browser's known configured origin, not an untrusted response value          |
| Lifetime        | Five minutes, no grace; one-use                                             |
| Session binding | Required except for `register`, `login-password`, and `login-recovery`      |
| Registration    | Epoch 0; verifies proposed public keys                                      |
| Mutation proof  | Membership by default; credential actions also require API-specified proofs |

- The challenge row is deleted in the same transaction as the protected write; a rollback leaves it usable.
- Resending an identical envelope after success fails with 403 `invalid_challenge`; a concurrent loser receives 409 `challenge_used`.
- A cached operation retry sends the same `request_id` and payload with a new challenge and receives the cached result.
- Background cleanup removes expired challenges ([operations](operations.md#background-cleanup)).

- Password KDF parameters: `{v:19,salt,memory_kib:65536,iterations:3,parallelism:1,length:32}`, salt 16 bytes.
- `P = Argon2id(password,salt,v=19,m=65536 KiB,t=3,p=1,len=32)`.
- `S = SHA256(E('password-kdf',deployment,account))`.
- Authentication seed: `HKDF(P,S,E('password-auth'),32)`; wrapping key uses info `E('password-wrap')`.

- Recovery uses exactly 12 English BIP-39 words with standard checksum, decoded to securely generated 16-byte entropy, not the BIP-39 passphrase seed.
- `T = SHA256(E('recovery-kdf',deployment,account,recovery_salt))`, recovery salt 32 bytes.
- Authentication seed: `HKDF(entropy,T,E('recovery-auth'),32)`; wrapping key uses info `E('recovery-wrap')`.
- Authentication seeds instantiate Ed25519; only public keys reach the server.

### Decoy accounts for unknown emails

- `auth/params`, login challenges, and `POST /session` answer for unknown accounts as for real ones.
- Server-only subkey: `K = HKDF(master,deployment_id,"anonce/server/decoy-account/v1",32)`; a second subkey with info `"anonce/server/decoy-signature/v1"` seeds the dummy signature check. Neither key is used for anything else.
- For normalized email `m`, with `M(label,x) = HMAC-SHA256(K,E(label,x))`:
  - `account_id = M('account-id',m)[:16]`.
  - KDF `salt = M('kdf-salt',m)[:16]`; `recovery_salt = M('recovery-salt',m)`.
  - KDF parameters equal the browser's; `password_kdf` is serialized in PostgreSQL `jsonb` key order.
- `credential_epoch = 1 + n`, where `n` counts consecutive zero 2-bit groups (at most 4) in the low bits of `M('epoch',account_id)[0]`. Roughly three quarters of decoys are epoch 1; the maximum is 5. `auth/params` and login challenges both derive it from the account ID alone.
- An unknown account fails `POST /session` with the same `401 invalid_credentials` as a wrong signature, after a dummy signature check.
- Limits: `register` still returns `email_exists` (no email verification exists); a real account's salt and epoch change with credential changes, so repeated observation can reveal it; epochs above 5 are never decoys; timing is made comparable, not proven equal.

## Vault

- Generate random 32-byte master key `V`; wrap it independently for password and recovery.
- **All wrapping and vault-object encryption uses ChaCha20-Poly1305, never AES**, with fresh random 12-byte nonces.
- Ciphertext includes the authentication tag.

| Wrapper field or derivation | Value                                                                        |
| --------------------------- | ---------------------------------------------------------------------------- |
| JSON                        | `{v:1,id,nonce,ciphertext}`, id 16 bytes                                     |
| AAD                         | `E('vault-wrap',deployment,account,UTF8(kind),wrapper_id,metadata_hash)`     |
| Kind                        | `password` or `recovery`                                                     |
| Password metadata hash      | `SHA256(E('password-params',salt,U64(19),U64(65536),U64(3),U64(1),U64(32)))` |
| Recovery metadata hash      | `SHA256(E('recovery-params',recovery_salt))`                                 |

| Vault object field or operation | Value                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSON                            | `{v:1,id,revision,nonce,ciphertext}`                                                                                                                  |
| Key                             | `HKDF(V,SHA256(E('vault-kdf',deployment,account,object_id)),E('vault-object'),32)`                                                                    |
| AAD                             | `E('vault-object',deployment,account,object_id,U64(revision))`                                                                                        |
| CAS                             | `expected_revision="0"` creates revision `"1"`; updates increment by one                                                                              |
| Contents                        | Membership seed, review content and recipient keys, pending issuance state, tokens, and exact pending submissions; plaintext never reaches the server |

- Passwords are normalized to Unicode NFC before UTF-8 encoding and Argon2id, so equivalent compositions derive the same keys.
- Opt-in same-device unlock ("Keep this browser unlocked", off by default) persists a nonextractable HKDF CryptoKey in IndexedDB and derives an in-memory ChaCha cache key for encrypted V/private state.
- Device cache v2 object: `{v:2,nonce,ciphertext}`; AAD is `E('device-cache-v2',deployment,account_id,U64(credential_epoch))`. Version 1 objects are rejected and treated as absent. The plaintext is an exact-key allowlist (`v`, `accountId`, `email`, `credentialEpoch`, `expiresAt`, `params`, `masterKey`, `membershipSeed`, `encryptionPrivateKey`, `pendingReviewCreates`, `pendingReviewPublishes`); it holds no authentication seed, CSRF token or session object. `expiresAt` is at most 12 hours after sign-in; an expired, epoch-mismatched or undecryptable cache is deleted. The AAD binds the credential epoch, not a revision, so someone with profile access can restore an older cache from the same epoch.
- Membership vault plaintext is exactly `{v:1,kind:'membership',seed,encryption_private_key}`; both private fields encode 32 bytes.
- Registration binds the independent account X25519 public key with the membership Ed25519 key.
- See [member key delivery](member-key-delivery.md) for the binding transcript, unlock checks, and encrypted device-cache state.
- This trusted-origin capability is not password-gated defense against malicious served code, XSS, or profile backups.
- Logout deletes capability/cache and the account's sealed local records, and invalidates in-flight work in the current tab.
- Registration, review mutations, response persistence, and decrypted review/result
  returns are bound to their originating session; sensitive page callbacks also
  check the current route.
- These guards cannot undo requests already dispatched, revoke copied content, or
  erase another tab's memory. Close other tabs on shared devices.
- Password/phrase changes preserve V/data through wrapping; they do not repair old snapshot compromise.

- Expired device-cache records are cleaned during restore after the session lookup, not proactively before a session.

## Reviews and blind authorizations

### Encrypted review content

- Before creating a draft, the browser generates a random 16-byte review ID,
  an independent random 32-byte content key, and an X25519 recipient key pair.
- The content key does not decrypt responses.
- Content plaintext contains exactly `{v:1,title,description,questions}`.
- Each question contains exactly `{id,type,label,required,choices:[{id,label}]}`, with type `text|single|multiple`.
- Question IDs, types, required flags, choices, and array structure are encrypted too.

- Encrypt UTF-8 JSON with the established ChaCha20-Poly1305 implementation using the content key and a fresh random 12-byte nonce.
- AAD is `E('review-content',deployment_id,org_id,review_id,U64(1))`.
- The envelope contains exactly `{v:1,nonce,ciphertext}`; ciphertext includes the 16-byte tag.
- Plaintext is at most 524288 bytes; ciphertext is 16–524304 bytes.

- The creator's vault object uses the review ID as its object ID.
- Its plaintext contains exactly `{v:1,kind:'review-keys',review_id,content_key,recipient_private_key}`.
- Both keys encode 32 bytes independently.
- Draft creation atomically stores the encrypted review and encrypted vault object.
- Updates reuse keys with fresh content nonces.
- Publication reuses the exact saved content envelope.

- Browser content validation requires a 1–300-byte title, a description of at most 65536 bytes, and 0–500 draft questions.
- Publication and responding require at least one question.
- Question IDs are unique and 1–100 bytes; labels are 1–2000 bytes. `required` is boolean.
- Text questions have no choices; single and multiple choice questions have 2–100 choices.
- Choice IDs are unique within their question and 1–100 bytes; choice labels are 1–1000 bytes.
- These bounds measure UTF-8 bytes, and the aggregate plaintext bound also applies.
- The server can validate envelope framing, not question semantics.
- Operators may reduce question, aggregate plaintext, description, and response
  limits within the [configuration bounds](operations.md#review-and-response-limits).
  `/api/public/config` exposes effective `limits`; browsers use them for new content
  and response validation. Protocol ceilings remain fixed for historical decoding.

### Descriptor v3

Descriptor is base64url exact JSON bytes, at most 786432 decoded bytes, containing exactly:

`{v:3,deployment_id,review_id,org_id,reviewer_membership_id,reviewer_certificate,encrypted_content,recipient_public_key,issuer_key_id,issuer_public_key}`.

- `encrypted_content`: the saved content envelope.
- Only descriptor version 3 is accepted.
- Quotas, schedules, and account IDs are not published in the descriptor.
- Creator signature: membership Ed25519 over `E('review-descriptor',descriptor_bytes)`.
- Descriptor hash: SHA256 of exact descriptor bytes.
- Published metadata is immutable.

- Verify the outer descriptor before opening its content.
- Browser answer encryption/decryption requires successfully authenticated, validated content; plaintext is not appended to the signed descriptor.
- Publication compares the stored encrypted envelope, membership, and issuer metadata under revision CAS.
- Before preparing publication, the browser requires a canonical 16-byte membership
  ID from the certificate response.
- Keys already exist in the vault; publication does not write another vault object.

- The server retains `max_responses` and opening/closing times in plaintext to enforce per-member authorization quotas and acceptance windows atomically.
- These settings are not E2EE.
- Public descriptors omit these settings; server enforcement is unchanged.
- No encrypted duplicate is used to imply confidentiality from the server.

- Member review responses contain `id`, `org_id`, `is_creator`, `encrypted_content`, `content_key_envelope` (caller's own envelope or `null`), `state`, `issuer_public_key`, and `issuer_key_id`.
- Only the creator also receives `revision`, `max_responses`, `opens_at`, `closes_at`, `issued_count`, and `accepted_count`.
- Creator association stays internal; responses do not expose creator account IDs, duplicate reviewer account IDs, or membership IDs.
- Published descriptors and signatures are fetched from the public endpoint, not repeated in member responses. `is_creator` is computed from the authenticated session, not supplied by the browser.

### Member content-key delivery

- Respondent navigation is `https://<origin>/#/respond/<review_id>`, with a canonical 16-byte base64url review ID and no secret parameters.
- Response routes reject query parameters and additional path segments.
- Authenticated review access obtains only the caller's HPKE envelope; anonymous submission remains credential-free.

- The [member key-delivery contract](member-key-delivery.md) defines normative account bindings, paginated recipient discovery, HPKE transcripts, atomic publication coverage, and browser-local completion.
- Publication start freezes all then-approved memberships and their encryption-key bindings.
- The browser verifies and encrypts frozen recipient pages, uploads bounded batches, and finalizes only complete coverage; see the linked contract for payloads and expiry.
- Approvals after snapshot creation have no historical key.
- Missing or corrupt keys lock only the affected review.
- Content-key access never grants answer decryption or response authorization.
- Published content is immutable; there is no key rotation.
- Deleting a draft removes its creator vault object, not copies, historical snapshots, or operation caches.

| Verification                 | Scope and limit                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Browser                      | Descriptor signature, certificate signatures/profile, deployment, organization, and certified membership key           |
| Creator association          | Server authorizes publication using its internal creator/membership records; public descriptor contains no account ID  |
| Historical decoding          | Ignores current certificate validity while retaining signature/profile checks, preserving decryption after expiry      |
| Backend publication/issuance | Enforces current validity and membership revocation                                                                    |
| Unproven history             | Browser checks cannot establish signing time, historical approval, or non-revocation; no trusted timestamp is provided |

| Blind authorization parameter     | Value                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------ |
| Dedicated review RSA key          | 3072 bits, exponent 65537                                                      |
| RFC 9474 variant                  | **RSABSSA-SHA384-PSS-Randomized**                                              |
| Hash / MGF / salt                 | SHA-384 / MGF1-SHA384 / 48 bytes; necessary exception to application SHA-256   |
| Authorization message             | `E('authorization',deployment,review_id,descriptor_hash,issuer_key_id,serial)` |
| Serial / RFC preparation prefix   | Random 32 bytes each                                                           |
| RSA signatures / blinded messages | 384 bytes                                                                      |

Use established libraries, not homegrown primitives.

- Browser encrypts pending `{request_id,serial,descriptor_hash,prepared_message,blinded_message,inverse}` before requesting issuance.
- The pending vault write and server quota/signature cache commit together.
- After a review closes (manually or when `closes_at` passes), the server deletes its issuance rows and the matching pending vault objects; see [architecture](architecture.md#issuance-purge-after-close) for effects and limits.
- Preserve exact prepared message, unblinding state and later exact submission for retries.

- The authenticated pending object also includes the encrypted response.
- Its compact recovery record pins the SHA-256 hash of the exact signed
  descriptor bytes instead of embedding the descriptor. It retains the pending,
  review, and request IDs, authorization state, encrypted response, revision,
  and bounded display metadata; it excludes nested issuance payloads and receipts.
- Remote recovery fetches and verifies the immutable public descriptor and
  compares its exact-byte hash with the authenticated pin before restoring local
  state. Recovery fails closed if that descriptor is unavailable or mismatched.
  Recovery needs the pending vault object, so it cannot restore a response from
  another browser after the review closes and the object is purged.
  Complete local pending records retain their descriptor.
- Pad serialized UTF-8 JSON plaintext with ASCII spaces to exactly 1048576 bytes before vault encryption; reject larger plaintext.
- Ciphertext is 1048592 bytes including the authentication tag.
- JSON readers accept the trailing whitespace.
- Reuse the exact encrypted object on issuance retries.
- Padding prevents direct answer-length linkage for new issuance objects, not previously stored objects, timing, or other metadata.

## Response encryption and receipts

- RFC 9180 HPKE base mode: X25519/HKDF-SHA256/ChaCha20-Poly1305, suite `0x0020/0x0001/0x0003`.
- Info is `E('response-hpke',deployment,review_id,descriptor_hash)`; AAD is `E('response-aad',deployment,review_id,descriptor_hash)`.
- Plaintext JSON: `{v:1,review_id,descriptor_hash,answers:{question_id:string|array}}`.
- Validate answers against the authenticated decrypted descriptor content in the browser; server cannot inspect plaintext.

| Size boundary                           |   Bytes | Meaning                                                      |
| --------------------------------------- | ------: | ------------------------------------------------------------ |
| Authenticated pending-object plaintext  | 1048576 | Fixed space-padded JSON before vault encryption              |
| Authenticated pending-object ciphertext | 1048592 | Padded plaintext plus authentication tag                     |
| Anonymous response ciphertext maximum   |  524288 | HPKE ciphertext including tag, excluding base64url expansion |
| Anonymous/public API request body       | 1048576 | Complete JSON including base64url expansion                  |
| Anonymous submission `prepared_message` |    1024 | Decoded bytes; the server rejects larger values              |

- These are different objects and limits.
- Before issuance, the browser preflights the exact response plaintext UTF-8 length plus the 16-byte tag; the server rejects oversized response ciphertext.
- The browser checks `max_response_bytes` against the unpadded response (plaintext plus tag), so padding never makes an acceptable answer too large; the server still rejects any ciphertext over the limit.
- The browser pads the response plaintext with ASCII spaces (valid JSON whitespace) before HPKE sealing. Ciphertext length, including the 16-byte tag, is the smallest protocol-fixed class that fits: 4096, 16384, 65536, 262144 or 524288 bytes. The classes do not depend on the configured limit.
- `max_response_bytes` must itself be one of these classes (minimum 4096); the browser rejects a response whose class exceeds it. The server enforces ciphertext length bounds, not membership in the padding classes.
- Readers accept the trailing whitespace; older unpadded responses still decrypt.
- Padding hides exact length only: the size class, timing, and other metadata remain visible.
- Registration accepts at most 32 initial `vault_objects`.

- Submission: `{review_id,issuer_key_id,prepared_message,signature,enc,ciphertext}`; `enc` is 32 bytes.
- Verify the prepared authorization and extract serial. `token_hash = SHA256(E('token',review_id,issuer_key_id,serial))`. `submission_hash = SHA256(E('submission',review_id,issuer_key_id,prepared_message,signature,enc,ciphertext))`.

- The token and full submission hashes remain internal replay/idempotency values; neither appears in receipts.
- Define `response_hash = SHA256(E('accepted-response-v2',deployment,review_id,descriptor_hash,issuer_key_id,enc,ciphertext))`, where `descriptor_hash` is SHA-256 of the exact verified descriptor bytes.

- Receipt contains exactly `{v:2,deployment_id,receipt_id,review_id,descriptor_hash,issuer_key_id,response_hash,accepted_at,receipt_key_id,signature}`.
- Ed25519 signature transcript: `E('receipt-v2',deployment,receipt_id,review_id,descriptor_hash,issuer_key_id,response_hash,U64(accepted_at),receipt_key_id)`.
- `accepted_at` is the UTC day start (00:00 UTC of the acceptance day) as a Unix-seconds decimal string; this is still receipt version 2 with the same transcript. Receipts issued earlier carry exact seconds and verify unchanged.
- Opening and closing are enforced at exact server time, not at day granularity.
- Exact spend retries return the original receipt; changed submissions for a spent token conflict.
- Acceptance and receipt persistence are one transaction.
- Only receipt version 2 is accepted.

- Receipt trust configuration contains exactly `{v:1,deployment_id,receipt_key_id,receipt_keys:[{receipt_key_id,receipt_public_key}]}`.
- Each key ID is SHA-256 of its raw 32-byte Ed25519 public key.
- Require unique IDs and an entry for the current `receipt_key_id`.
- Historical keys must be explicitly trusted by the operator; receipt fields cannot introduce verification keys.
- Public configuration v2 publishes this keyring alongside the other deployment configuration.
- Verification trusts the deployment's public configuration and served browser code; receipt fields cannot establish their own trust.

- Submission and reviewer flows require the expected deployment, review, exact descriptor hash, issuer, and independently computed response hash.
- Reviewers verify the receipt and item ID before decryption and use only the signed acceptance time.
- A failed receipt check makes that record invalid without
  blocking other records.
- Receipt timestamps are server assertions, not trusted timestamps. The browser shows a UTC date; results and JSON/CSV exports round older exact-second values down to the day.
- Receipts do not prove answer correctness, continued storage,
  completeness of results, or anonymity.

### Acceptance sequence

1. Check the token spend. An identical submission hash returns the original receipt, including after review closure; a different hash conflicts.
2. For an unspent token, validate review eligibility, authorization signature, and ciphertext framing.
3. Atomically persist the spend, ciphertext, and signed receipt, and increment `accepted_count` before replying.

- Issuance, validation rejection, rollback, exact retries, and conflicting replays do not increment `accepted_count`.
- This counts committed encrypted records, not proven-valid plaintext: the server cannot decrypt answers.
- Reviewers isolate unreadable or invalid responses, display their status, and report them in exports without blocking valid records.

## Test vectors

Committed vectors in [`testdata/`](https://github.com/mandipnotroot/anonce-platform/tree/main/testdata) are shared by Go and browser tests:

| File                                                                            | Content                                                                                           |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `encoding-context-v1.json`                                                      | `E()` encodings                                                                                   |
| `challenge-v1.json`, `member-key-binding-v1.json`                               | Challenge transcript and membership encryption-key binding signature                              |
| `authorization-v1.json`                                                         | Authorization prefix, prepared message, token, submission and response hashes                     |
| `trust-fingerprint-v1.json`                                                     | Trust-anchor fingerprint                                                                          |
| `kdf-v1.json`, `vault-v1.json`, `device-cache-v2.json`, `hpke-contexts-v1.json` | Password and recovery derivation (including non-NFC input), vault, device cache and HPKE contexts |
| `receipt-v2.json`, `review-content-v1.json`                                     | Receipts and review content                                                                       |

## Browser implementation references

- [Browser cryptography](https://github.com/mandipnotroot/anonce-platform/blob/main/web/js/crypto/index.js)
- [Interoperability vectors and tests](https://github.com/mandipnotroot/anonce-platform/tree/main/tests/web/crypto)
