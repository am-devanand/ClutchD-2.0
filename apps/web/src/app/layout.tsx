import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "@/lib/config";
import { I18nProvider } from "@/lib/i18n";
import { SessionProvider } from "@/lib/session";
import { RootShell } from "@/components/root-shell";
import "leaflet/dist/leaflet.css";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "ClutchD — vehicle care, sorted",
    template: "%s · ClutchD",
  },
  description:
    "ClutchD brings mobile mechanics, Virtual Garages and verified physical garages to Coimbatore drivers in English and Tamil.",
  applicationName: "ClutchD",
  robots: { index: true, follow: true },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const store = await cookies();
  const initialLocale = store.get(LOCALE_COOKIE)?.value === "ta" ? "ta" : "en";

  return (
    <html lang={initialLocale}>
      <body>
        <I18nProvider initialLocale={initialLocale}>
          <SessionProvider>
            {/*
              `RootShell` keeps the service-location provider mounted once,
              above the router, for every customer route. The public checkout
              (`/pay`, `/pay/return`) is the exception: it skips that provider
              and the site chrome because it runs in a system browser with no
              ClutchD session.
            */}
            <RootShell>{children}</RootShell>
          </SessionProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
