import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "@/lib/config";
import { I18nProvider } from "@/lib/i18n";
import { SessionProvider } from "@/lib/session";
import { SiteFooter, SiteHeader } from "@/components/site-chrome";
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
            <div className="flex min-h-screen flex-col">
              <SiteHeader />
              <main className="flex-1">{children}</main>
              <SiteFooter />
            </div>
          </SessionProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
