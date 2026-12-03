"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import { LoadingBlock } from "./ui";

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { user, loading } = useSession();
  const { t } = useI18n();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (loading || user) return;
    // Preserve query parameters such as `?issue=brakes` or `?vehicle=…` so the
    // user lands back on the same booking flow after signing in.
    const search = typeof window === "undefined" ? "" : window.location.search;
    const next = `${pathname}${search}`;
    router.replace(`/login?next=${encodeURIComponent(next)}`);
  }, [loading, user, router, pathname]);

  if (loading) return <LoadingBlock label={t("common.loading")} />;
  if (!user) return null;
  return <>{children}</>;
}
