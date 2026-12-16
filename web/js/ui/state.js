// SPDX-License-Identifier: AGPL-3.0-only
// All mutable UI state lives on this one object so modules share it without
// reassigning imported bindings.
export const state = {
  session: null,
  orgs: [],
  reviews: [],
  currentOrg: null,
  phrase: null,
  returnRoute: null,
  review: null,
  pendingResponses: [],
  reviewNext: null,
  busy: false,
  loadGeneration: 0,
  lastFocusedRouteHash: location.hash.replace(/^#/, ""),
  acknowledgedPhraseHash: location.hash,
  // The member list is paged: items accumulate across "Load more members".
  // epoch changes whenever the list is reset or reloaded so late page
  // responses for an earlier list are ignored.
  members: { orgId: null, items: [], next: null, epoch: 0 },
  // The member control last used, so focus survives a list re-render even
  // when the control was disabled while its request ran.
  memberFocus: null,
};

export function resetOrganizationView() {
  state.reviews = [];
  state.pendingResponses = [];
  state.reviewNext = null;
}
