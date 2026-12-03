import type { User } from "@clutchd/contracts";

/** Role checks are explicit; never infer admin access from the UI alone. */
export function hasRole(
  user: Pick<User, "roles"> | null | undefined,
  role: string,
): boolean {
  return Boolean(user?.roles?.includes(role));
}

export function canAccessAdmin(user: Pick<User, "roles"> | null | undefined): boolean {
  return hasRole(user, "admin");
}

/** The provider console is for any signed-in account; creating a profile is
 * separate from having one. */
export function canOpenProviderConsole(user: Pick<User, "roles"> | null | undefined): boolean {
  return Boolean(user);
}

/**
 * A nav item stays active for its own page and any nested route, but not for a
 * sibling whose href merely shares a prefix (for example `/garage` must not
 * highlight while `/garages` is open).
 */
export function isActiveNav(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
