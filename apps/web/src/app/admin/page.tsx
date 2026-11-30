"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Provider } from "@clutchd/contracts";
import { api, errorMessage } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import { formatDateTime, formatMoney, humanise } from "@/lib/format";
import { AuthGuard } from "@/components/auth-guard";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  PageHeader,
  Stat,
  StatusBadge,
} from "@/components/ui";
import { CheckIcon, DocIcon, ShieldIcon } from "@/components/icons";

interface AdminStats {
  users: number;
  providers: number;
  verified_providers: number;
  bookings: number;
  open_bookings: number;
  captured_revenue_paise: number;
}

interface KycItem {
  id: string;
  provider_id: string;
  document_type: string;
  identifier_masked: string | null;
  file_key: string | null;
  status: string;
  created_at: string;
}

interface AuditItem {
  id: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export default function AdminPage() {
  return (
    <AuthGuard>
      <AdminGate>
        <AdminConsole />
      </AdminGate>
    </AuthGuard>
  );
}

function AdminGate({ children }: { children: React.ReactNode }) {
  const { user, loading } = useSession();
  const router = useRouter();
  const { t } = useI18n();
  const isAdmin = Boolean(user?.roles?.includes("admin"));

  useEffect(() => {
    if (!loading && user && !isAdmin) router.replace("/dashboard");
  }, [loading, user, isAdmin, router]);

  if (loading) return <div className="mx-auto max-w-4xl px-4 py-14"><LoadingBlock label={t("common.loading")} /></div>;
  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-14">
        <EmptyState title="Admin access required" body="This area is restricted to accounts with the admin role." />
      </div>
    );
  }
  return <>{children}</>;
}

function AdminConsole() {
  const { t } = useI18n();
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [kyc, setKyc] = useState<KycItem[] | null>(null);
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [audit, setAudit] = useState<AuditItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [statsBody, kycBody, providerBody, auditBody] = await Promise.all([
        api.get<AdminStats>("/api/v1/admin/stats"),
        api.get<KycItem[]>("/api/v1/admin/kyc?status=pending"),
        api.get<Provider[]>("/api/v1/admin/providers?limit=100"),
        api.get<AuditItem[]>("/api/v1/admin/audit?limit=40"),
      ]);
      setStats(statsBody);
      setKyc(kycBody);
      setProviders(providerBody);
      setAudit(auditBody);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const providerNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const provider of providers ?? []) map.set(provider.id, provider.display_name);
    return map;
  }, [providers]);

  async function reviewKyc(document: KycItem, status: "approved" | "rejected") {
    setBusy(`kyc:${document.id}`);
    setError(null);
    try {
      await api.post(`/api/v1/admin/kyc/${document.id}/review`, { status });
      setNotice(`Document ${status}.`);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function verify(provider: Provider, verified: boolean) {
    setBusy(`verify:${provider.id}`);
    setError(null);
    try {
      await api.post(`/api/v1/admin/providers/${provider.id}/verify`, { verified });
      setNotice(`${provider.display_name} ${verified ? "verified" : "unverified"}.`);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader eyebrow="Operations" title={t("admin.title")} body={t("admin.subtitle")} />

      {error && <div className="mt-6"><ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("common.retry")} /></div>}
      {notice && <div className="mt-6 rounded-2xl border border-moss/30 bg-[#e6ecd8] px-4 py-3 text-sm text-[#41501f]">{notice}</div>}

      {stats === null ? (
        <div className="mt-8"><LoadingBlock label={t("common.loading")} /></div>
      ) : (
        <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t("admin.stats.users")} value={stats.users} />
          <Stat label={t("admin.stats.providers")} value={stats.providers} hint={`${stats.verified_providers} verified`} />
          <Stat label={t("admin.stats.bookings")} value={stats.bookings} hint={`${stats.open_bookings} open`} />
          <Stat label={t("admin.stats.revenue")} value={formatMoney(stats.captured_revenue_paise)} />
        </div>
      )}

      <section className="mt-10">
        <div className="flex items-end justify-between gap-3">
          <h2 className="flex items-center gap-2 text-2xl"><DocIcon className="size-5 text-terracotta" /> {t("admin.kyc.title")}</h2>
          <span className="text-xs text-ink-faint">{kyc?.length ?? 0} pending</span>
        </div>
        <div className="mt-4 space-y-3">
          {kyc === null ? (
            <LoadingBlock label={t("common.loading")} />
          ) : kyc.length === 0 ? (
            <EmptyState title={t("admin.noKyc")} />
          ) : (
            kyc.map((document) => (
              <Card key={document.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                <div>
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {humanise(document.document_type)}
                    <StatusBadge status={document.status} />
                  </p>
                  <p className="mt-1 text-xs text-ink-faint">
                    {providerNames.get(document.provider_id) ?? document.provider_id.slice(0, 8)} ·{" "}
                    {document.identifier_masked ?? "no identifier"} · {formatDateTime(document.created_at)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="teal" loading={busy === `kyc:${document.id}`} onClick={() => void reviewKyc(document, "approved")}>
                    <CheckIcon className="size-3.5" /> Approve
                  </Button>
                  <Button size="sm" variant="danger" disabled={busy === `kyc:${document.id}`} onClick={() => void reviewKyc(document, "rejected")}>
                    Reject
                  </Button>
                </div>
              </Card>
            ))
          )}
        </div>
      </section>

      <section className="mt-10">
        <div className="flex items-end justify-between gap-3">
          <h2 className="flex items-center gap-2 text-2xl"><ShieldIcon className="size-5 text-teal" /> {t("admin.providers")}</h2>
          <span className="text-xs text-ink-faint">{providers?.length ?? 0} total</span>
        </div>
        <div className="mt-4 overflow-hidden rounded-[var(--radius-card)] border border-line bg-[#fbf8f1]">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-[11px] uppercase tracking-[0.12em] text-ink-faint">
              <tr>
                <th className="px-4 py-3 font-semibold">Provider</th>
                <th className="hidden px-4 py-3 font-semibold sm:table-cell">Kind</th>
                <th className="hidden px-4 py-3 font-semibold md:table-cell">Status</th>
                <th className="px-4 py-3 text-right font-semibold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {providers === null ? (
                <tr><td className="px-4 py-6 text-ink-faint" colSpan={4}>Loading…</td></tr>
              ) : providers.length === 0 ? (
                <tr><td className="px-4 py-6 text-ink-faint" colSpan={4}>No providers yet.</td></tr>
              ) : (
                providers.map((provider) => (
                  <tr key={provider.id}>
                    <td className="px-4 py-3">
                      <p className="font-semibold">{provider.display_name}</p>
                      <p className="text-xs text-ink-faint">{provider.city} · {provider.rating.toFixed(1)} ★</p>
                    </td>
                    <td className="hidden px-4 py-3 sm:table-cell">
                      <Badge>{humanise(provider.kind)}</Badge>
                    </td>
                    <td className="hidden px-4 py-3 md:table-cell">
                      <StatusBadge status={provider.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      {provider.verified ? (
                        <Button size="sm" variant="ghost" disabled={busy === `verify:${provider.id}`} onClick={() => void verify(provider, false)}>
                          Unverify
                        </Button>
                      ) : (
                        <Button size="sm" variant="secondary" loading={busy === `verify:${provider.id}`} onClick={() => void verify(provider, true)}>
                          {t("admin.verify")}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="text-2xl">Audit log</h2>
        <div className="mt-4 space-y-2">
          {audit === null ? (
            <LoadingBlock label={t("common.loading")} />
          ) : audit.length === 0 ? (
            <EmptyState title="No admin actions recorded yet." />
          ) : (
            audit.map((item) => (
              <div key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-line bg-[#fbf8f1] px-4 py-2.5 text-sm">
                <span className="font-mono text-xs text-ink">{item.action}</span>
                <span className="text-xs text-ink-faint">
                  {item.entity_type}{item.entity_id ? ` #${item.entity_id.slice(0, 8)}` : ""} · {formatDateTime(item.created_at)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
