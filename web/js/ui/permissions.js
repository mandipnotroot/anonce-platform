// SPDX-License-Identifier: AGPL-3.0-only
export const isApprovedOrganization = (organization) =>
  String(organization?.status || "").toLowerCase() === "approved";
export const canCreateReviews = (organization) =>
  isApprovedOrganization(organization) &&
  ["owner", "admin", "reviewer"].includes(organization?.role);
export const canManageMemberships = (organization) =>
  isApprovedOrganization(organization) &&
  ["owner", "admin"].includes(organization?.role);
export const loadMembersIfAllowed = (organization, load) => {
  if (canManageMemberships(organization)) load();
};
export const isRouteAllowedForScope = (account, route) =>
  account?.scope === "full" || route === "account";
export const isPermissionError = (error) =>
  error?.status === 403 ||
  ["forbidden", "FORBIDDEN", "recovery_scope", "RECOVERY_SCOPE"].includes(
    error?.code,
  );
export const findApprovedOrganization = (memberships, id) =>
  (id
    ? memberships.find(
        (organization) =>
          organization.id === id && isApprovedOrganization(organization),
      )
    : memberships.find(isApprovedOrganization)) || null;
export const isReviewOwner = (r) => r.is_creator === true;
