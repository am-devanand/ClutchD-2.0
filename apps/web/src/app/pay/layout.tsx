import type { Metadata } from "next";

/**
 * The hosted checkout is a capability URL, not a search result. It must never
 * be indexed, archived or followed; the route-specific `X-Robots-Tag` header
 * repeats this at the HTTP layer.
 */
export const metadata: Metadata = {
  title: "Secure checkout",
  description: "Complete your ClutchD payment securely.",
  robots: { index: false, follow: false },
};

export default function PayLayout({ children }: { children: React.ReactNode }) {
  return children;
}
