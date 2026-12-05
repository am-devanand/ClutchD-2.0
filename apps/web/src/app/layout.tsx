import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "@/lib/config";
import { I18nProvider } from "@/lib/i18n";
import { SessionProvider } from "@/lib/session";
import { ServiceLocationProvider } from "@/lib/service-location";
import { AppChrome } from "@/components/site-chrome";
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
              The service location lives above the router, not inside a screen.
              A screen's shell is unmounted by the App Router on every client
              navigation, which silently reset the customer's chosen location;
              mounted here it is one value for the whole session, shared by the
              map, the booking wizard, the provider list and the header — and a
              direct visit to any customer route still starts cleanly from the
              default city.
            */}
            <ServiceLocationProvider>
              <AppChrome>{children}</AppChrome>
            </ServiceLocationProvider>
          </SessionProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
