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

/**
 * Routes that render the authenticated customer application inside its own
 * shell (`AppShell`): premium header, floating navigation and the PRO control.
 *
 * Public marketing pages and the provider/admin consoles keep the original
 * site chrome. Matching is prefix-based so nested routes such as
 * `/vehicles/<id>` stay in the app shell.
 */
export const CUSTOMER_APP_PREFIXES = [
  "/dashboard",
  "/service",
  "/schedule",
  "/vehicles",
  "/history",
  "/pro",
  "/account",
  "/providers",
] as const;

export function isCustomerAppRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split("?")[0] ?? pathname;
  return CUSTOMER_APP_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/**
 * Public checkout routes are opened by the native Customer app in a system
 * browser. They must never depend on a Web session, the customer chrome or the
 * service-location bootstrap, so the layout and session provider check this
 * predicate before doing any authenticated work.
 */
export function isPublicCheckoutRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split("?")[0] ?? pathname;
  return path === "/pay" || path.startsWith("/pay/");
}
