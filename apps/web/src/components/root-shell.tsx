"use client";

import { usePathname } from "next/navigation";
import { isPublicCheckoutRoute } from "@/lib/navigation";
import { ServiceLocationProvider } from "@/lib/service-location";
import { AppChrome } from "./site-chrome";

/**
 * Provider boundary shared by every route.
 *
 * The public checkout is opened in a system browser with no ClutchD session.
 * Mounting the service-location provider there would ask for GPS and start a
 * geocode lookup on a page that has nothing to do with a service location, so
 * the public branch deliberately renders only the page (and `AppChrome` knows
 * to omit the site header and footer).
 */
export function RootShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  if (isPublicCheckoutRoute(pathname)) {
    return <AppChrome>{children}</AppChrome>;
  }

  return (
    <ServiceLocationProvider>
      <AppChrome>{children}</AppChrome>
    </ServiceLocationProvider>
  );
}
