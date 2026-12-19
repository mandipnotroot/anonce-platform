// SPDX-License-Identifier: AGPL-3.0-only
// Public application facade used by the user interface. Implementation lives
// in the sibling modules; this list is the supported surface.
import * as C from "../../dist/crypto.bundle.js";

export { getSourceURL } from "./session.js";
export { getSession, login, register, logout } from "./auth.js";
export { changePassword, rotateRecovery, recover } from "./credentials.js";
export {
  listOrganizations,
  createOrganization,
  listMembers,
  addMember,
  createInvite,
  acceptInvite,
  approveMember,
  revokeMember,
  changeMemberRole,
} from "./organizations.js";
export {
  listReviews,
  getReview,
  createReview,
  updateReview,
  closeReview,
  deleteReview,
} from "./reviews.js";
export { publishReview } from "./publication.js";
export { listPendingResponses } from "./pending.js";
export {
  prepareResponse,
  listResponses,
  exportResponses,
} from "./responses.js";
export {
  submitResponse,
  processDueSubmissions,
  lookupReceipt,
} from "./receipts.js";
// Limits are those the server published and crypto accepted.
export const getLimits = () => C.getLimits();
export const MAX_TITLE_BYTES = C.MAX_TITLE_BYTES;
