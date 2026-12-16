// SPDX-License-Identifier: AGPL-3.0-only
// Organizations, members, invites and membership certificates.
import { request } from "../lib/api.js";
import { id, time, keyUnavailable, list } from "./util.js";
import { store, active, checkGeneration } from "./session.js";
import { signed, mutation } from "./member-request.js";

export async function refreshMemberships() {
  const s = active(),
    expectedGeneration = store.generation;
  const session = await request("/api/member/me");
  checkGeneration(expectedGeneration, s);
  if (
    session.account_id !== s.accountId ||
    session.credential_epoch !== s.session.credential_epoch ||
    !Array.isArray(session.memberships)
  )
    throw keyUnavailable();
  s.session.memberships = session.memberships;
  return session.memberships;
}
export const listOrganizations = async () =>
  list(await request("/api/member/orgs"), (o) => ({
    ...o,
    id: o.org_id || o.id,
    status: o.status || o.state,
  }));
export const createOrganization = ({ name }) =>
  mutation("/orgs", "org-create", { name });
// The server returns at most 100 members per page and a `next` cursor or null.
export const listMembers = async ({ orgId, after }) =>
  list(
    await request(
      `/api/member/orgs/${orgId}/members${after ? "?after=" + encodeURIComponent(after) : ""}`,
    ),
  );
export const addMember = ({ orgId, email, role }) =>
  mutation(`/orgs/${orgId}/members`, "member-add", { email, role });
export const createInvite = async ({ orgId, role, expiresAt }) => {
  const result = await mutation(`/orgs/${orgId}/invites`, "invite-create", {
    role,
    expires_at: time(expiresAt),
  });
  return { token: result.token };
};
export const acceptInvite = ({ token }) =>
  mutation("/invites/accept", "invite-accept", { invite_token: token });
export const approveMember = ({ orgId, memberId }) =>
  mutation(`/orgs/${orgId}/members/${memberId}/approve`, "member-approve");
export const revokeMember = ({ orgId, memberId }) =>
  mutation(`/orgs/${orgId}/members/${memberId}/revoke`, "member-revoke");
export const changeMemberRole = ({ orgId, memberId, role }) =>
  mutation(`/orgs/${orgId}/members/${memberId}/role`, "member-role", { role });
export async function ensureCertificate(
  orgId,
  expectedGeneration = store.generation,
) {
  const s = active();
  checkGeneration(expectedGeneration, s);
  const certificate = await request(`/api/member/orgs/${orgId}/certificate`);
  checkGeneration(expectedGeneration, s);
  if (
    certificate.expires_at !== undefined &&
    BigInt(certificate.expires_at) <=
      BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 3600)
  ) {
    return signed(
      `/api/member/orgs/${orgId}/certificate/renew`,
      "certificate-renew",
      { request_id: id() },
      undefined,
      "POST",
      expectedGeneration,
    );
  }
  return certificate;
}
