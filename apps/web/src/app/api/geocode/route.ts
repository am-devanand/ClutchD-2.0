import { type NextRequest, NextResponse } from "next/server";
import { GET as handleGeocode } from "@/lib/geocoder";

/**
 * Same-origin geocoder endpoint.
 *
 * Thin route: the policy, the cache and the cross-process request gate all live
 * in `lib/geocoder.ts` so they can be unit tested without a request object.
 *
 * The browser only ever talks to this origin. This route forwards the place
 * query (or, for a reverse lookup, the GPS coordinates) to the configured
 * geocoding provider — public Nominatim by default. Proxying does not anonymise
 * or eliminate that external processing; see `docs/CUSTOMER-APP.md`.
 */
export const runtime = "nodejs";
export const revalidate = 0;

export function GET(request: NextRequest): Promise<NextResponse> {
  return handleGeocode(request);
}
