export type RoleMembership = {
  role: string;
  campaign_id: number | null;
};

// Owner is a platform-wide role. A campaign-scoped row must never unlock
// the owner console, and an unknown or unloaded role list fails closed.
export function hasGlobalRole(roles: RoleMembership[], wanted: string): boolean {
  return roles.some((row) => row.role === wanted && row.campaign_id == null);
}

export function canSeeRoute(route: string, roles: RoleMembership[]): boolean {
  if (route === '/owner') return hasGlobalRole(roles, 'owner');
  return true;
}
