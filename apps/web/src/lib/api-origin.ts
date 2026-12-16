/**
 * The one place the public API origin is resolved.
 *
 * `NEXT_PUBLIC_API_URL` is inlined into the browser bundle by `next build` and
 * is also read by the server-side checkout CSP (`src/proxy.ts`). Both go
 * through this module, so the origin the bundle calls and the origin the policy
 * allows can never disagree.
 *
 * The value must be an *origin*: scheme, host and optional port. A path would
 * silently change every request, because the client appends `/api/v1/...`
 * itself, so anything beyond an origin is rejected rather than trimmed.
 */

/** Development default: the API started directly by `make dev-api`. */
export const DEFAULT_API_ORIGIN = "http://localhost:8000";

export type ApiOriginParse =
  | { ok: true; origin: string }
  | { ok: false; reason: string };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");
}

export function parseApiOrigin(raw: string | undefined | null): ApiOriginParse {
  const value = raw?.trim() ?? "";
  if (!value) {
    return { ok: false, reason: "NEXT_PUBLIC_API_URL is not set" };
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return {
      ok: false,
      reason: `NEXT_PUBLIC_API_URL is not a valid absolute URL: ${value}`,
    };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      ok: false,
      reason: `NEXT_PUBLIC_API_URL must use http or https, not ${url.protocol}`,
    };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "NEXT_PUBLIC_API_URL must not contain credentials" };
  }
  if (url.pathname !== "/") {
    return {
      ok: false,
      reason: `NEXT_PUBLIC_API_URL must be an origin without a path: ${value}`,
    };
  }
  if (url.search || url.hash) {
    return {
      ok: false,
      reason: `NEXT_PUBLIC_API_URL must not contain a query or fragment: ${value}`,
    };
  }

  return { ok: true, origin: url.origin };
}

/**
 * Lenient resolution for runtime code: the origin is all the CSP or the client
 * can use, so a value with a path is reduced to its origin. An unusable value
 * falls back to the development default instead of crashing a page.
 * Production builds are validated by {@link requireApiOrigin} before they can
 * reach this state.
 */
export function resolveApiOrigin(raw: string | undefined | null): string {
  const value = raw?.trim();
  if (!value) return DEFAULT_API_ORIGIN;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return DEFAULT_API_ORIGIN;
    }
    return url.origin;
  } catch {
    return DEFAULT_API_ORIGIN;
  }
}

export interface RequireApiOriginOptions {
  /** Throw when the variable is missing instead of using the default. */
  required?: boolean;
  /** Reject plain HTTP unless the host is loopback. */
  requireHttpsForPublicHost?: boolean;
}

/**
 * Strict resolution for build time. A production build must name a real
 * public origin; a plain-HTTP origin is only tolerated on loopback, which is
 * the local Compose stack behind Caddy on `localhost:8080`.
 */
export function requireApiOrigin(
  raw: string | undefined | null,
  options: RequireApiOriginOptions = {},
): string {
  const value = raw?.trim() ?? "";
  if (!value) {
    if (options.required) {
      throw new Error(
        "NEXT_PUBLIC_API_URL is not set. Set it to the public web origin, " +
          "for example https://staging.example.com",
      );
    }
    return DEFAULT_API_ORIGIN;
  }

  const parsed = parseApiOrigin(value);
  if (!parsed.ok) {
    throw new Error(
      `${parsed.reason}. Set NEXT_PUBLIC_API_URL to the public web origin, ` +
        "for example https://staging.example.com",
    );
  }

  if (options.requireHttpsForPublicHost) {
    const { protocol, hostname } = new URL(parsed.origin);
    if (protocol !== "https:" && !isLoopback(hostname)) {
      throw new Error(
        `NEXT_PUBLIC_API_URL must use HTTPS for a public host: ${parsed.origin}. ` +
          "Plain HTTP is only allowed for localhost development.",
      );
    }
  }

  return parsed.origin;
}

/**
 * Build-time gate called from `next.config.ts`. `next build` always runs with
 * `NODE_ENV=production`, so a bare build without the variable fails instead of
 * shipping a bundle pointed at localhost.
 */
export function validateApiOriginEnv(env: {
  NEXT_PUBLIC_API_URL?: string;
  NODE_ENV?: string;
}): string {
  const isProductionBuild = env.NODE_ENV === "production";
  return requireApiOrigin(env.NEXT_PUBLIC_API_URL, {
    required: isProductionBuild,
    requireHttpsForPublicHost: isProductionBuild,
  });
}
