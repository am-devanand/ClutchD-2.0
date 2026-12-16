import type { Metadata } from "next";
import { headers } from "next/headers";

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

// A nonce is only valid for the dynamically rendered response that received
// it. This also makes the requirement explicit even though the root layout's
// cookie read already opts the tree into dynamic rendering.
export const dynamic = "force-dynamic";

export default async function PayLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const nonce = (await headers()).get("x-nonce") ?? null;

  return (
    <>
      {/* The checkout script loader reads this before injecting Razorpay. */}
      {nonce ? <meta name="csp-nonce" content={nonce} /> : null}
      {children}
    </>
  );
}
