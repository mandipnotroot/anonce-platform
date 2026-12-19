// SPDX-License-Identifier: AGPL-3.0-only
// Public cryptographic API. Primitives, encodings and contexts live in the
// sibling modules; keep this list identical to the documented exports.
export {
  CryptoError,
  toBase64url,
  fromBase64url,
  utf8,
  u64be,
  encodeContext,
  hashBytes,
} from "./encoding.js";
export {
  DEFAULT_LIMITS,
  MAX_TITLE_BYTES,
  RESPONSE_PADDING_CLASSES,
  getLimits,
  initCrypto,
  getReceiptTrust,
} from "./config.js";
export {
  generateRecovery,
  passwordMetadataHash,
  recoveryMetadataHash,
  derivePassword,
  deriveRecovery,
} from "./kdf.js";
export {
  generateMembershipKey,
  generateRecipientKey,
  recipientPublicKey,
  authenticationPublicKey,
  generateMemberEncryptionKeyPair,
  memberEncryptionPublicKey,
  membershipPublicKey,
  signMemberEncryptionKeyBinding,
  memberEncryptionKeyBinding,
  verifyMemberEncryptionKeyBinding,
  verifyContentRecipient,
  signChallenge,
  signDescriptor,
} from "./keys.js";
export {
  wrapVaultMaster,
  unwrapVaultMaster,
  sealVaultObject,
  openVaultObject,
  sealDeviceCache,
  openDeviceCache,
} from "./vault.js";
export { sealReviewContentKey, openReviewContentKey } from "./content-key.js";
export {
  validateReviewContent,
  generateContentKey,
  sealReviewContent,
  openDraftContent,
  openDescriptorContent,
  verifyDescriptor,
  validateIssuerKey,
} from "./descriptor.js";
export {
  prepareAuthorization,
  finalizeAuthorization,
  verifyAuthorization,
} from "./authorization.js";
export {
  encryptResponse,
  decryptResponse,
  responseHash,
  verifyReceipt,
} from "./response.js";
