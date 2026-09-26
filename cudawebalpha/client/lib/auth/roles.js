/**
 * What an account actually is, in one place.
 *
 * There are TWO roles on every account and they answer different questions.
 * `role` is global — "admin" means a cudaweb superadmin across all
 * organizations, and it is "user" for very nearly everybody. `org_role` is
 * membership in one organization: owner, admin, or member.
 *
 * Reporting the global role on its own is what made the Profile tab call an
 * organization's owner a "user". It was not wrong about the field; it was
 * answering a question nobody asked. Someone who administers their
 * organization is an administrator, and the screen has to say so.
 *
 * Kept here rather than in any one page because useAuth, the Profile tab and
 * the Organization tab all have to agree — a person who is an admin on one
 * screen and a user on the next has been told something false on one of them.
 */

export const OWNER = 'owner';
export const ADMIN = 'admin';
export const MEMBER = 'member';

const norm = (value) => String(value ?? '').trim().toLowerCase();

/** The global role, which is "admin" only for a cudaweb-wide superadmin. */
export function isSuperAdmin(account) {
  return norm(account?.role) === ADMIN;
}

/** Owner counts as an admin: it is strictly more privileged, never less. */
export function isOrgAdmin(account) {
  const orgRole = norm(account?.org_role ?? account?.orgRole);
  return orgRole === OWNER || orgRole === ADMIN || isSuperAdmin(account);
}

/**
 * Administers cudaweb — by organization role, or by a grant made in the app.
 *
 * The grant is cudaweb's own and the control plane knows nothing about it, so
 * `org_role` alone cannot answer this. Pass `cudaweb_admin` from LinkdOut,
 * which derives it per request. Leaving it out is safe: this then answers
 * exactly what the organization role implies, which is what every caller
 * without that information should get.
 */
export function isCudawebAdmin(account) {
  return account?.cudaweb_admin === true || isOrgAdmin(account);
}

/**
 * One label for "what am I", most specific first.
 *
 * An organization owner is shown as the owner rather than as an administrator,
 * because within their organization that is the more accurate of the two and
 * it is the one that decides what they can do to other admins.
 */
export function roleLabel(account) {
  const orgRole = norm(account?.org_role ?? account?.orgRole);
  if (orgRole === OWNER) return 'Organization owner';
  if (orgRole === ADMIN) return 'Organization admin';
  if (isSuperAdmin(account)) return 'cudaweb superadmin';
  // Granted in the app rather than carried by the organization role. Named for
  // what it is, so it is never mistaken for a change to the organization.
  if (account?.cudaweb_admin === true) return 'cudaweb administrator';
  if (orgRole === MEMBER) return 'Organization member';
  return 'Personal account';
}

/** A sentence for the label above, so the chip does not have to be guessed at. */
export function roleBlurb(account) {
  const orgRole = norm(account?.org_role ?? account?.orgRole);
  if (orgRole === OWNER) {
    return 'You own this organization: you administer cudaweb for it, and can make another member a cudaweb administrator.';
  }
  if (orgRole === ADMIN) {
    return 'You administer cudaweb for this organization: you can approve nodes, confirm profiles, create LinkdOut servers, and make another member an administrator.';
  }
  if (isSuperAdmin(account)) {
    return 'You are a cudaweb superadmin, with access across organizations.';
  }
  if (account?.cudaweb_admin === true) {
    return 'An administrator granted you cudaweb administrator access: you can approve nodes, confirm profiles, create LinkdOut servers, and moderate their feeds. Your organization membership and its billing are unchanged.';
  }
  if (orgRole === MEMBER) {
    return 'You are a member of this organization. A cudaweb administrator approves nodes and confirms profiles; one of them can grant you that access.';
  }
  return 'This account does not belong to an organization.';
}

/** Colour for the chip, so admin standing reads as standing at a glance. */
export function roleColor(account) {
  const orgRole = norm(account?.org_role ?? account?.orgRole);
  if (orgRole === OWNER) return 'primary';
  if (isCudawebAdmin(account)) return 'secondary';
  return 'default';
}
