"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Provider } from "@clutchd/contracts";
import { api, errorMessage } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import { formatDateTime, formatMoney, humanise } from "@/lib/format";
import { providerKindLabel } from "@clutchd/domain";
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
  SuccessNotice,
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

interface AdminBooking {
  id: string;
  status: string;
  customer_id: string;
  provider_id: string | null;
  total_paise: number;
  issue_tag: string | null;
  created_at: string;
}

interface ReconciliationPayment {
  id: string;
  booking_id: string;
  method: string;
  status: string;
  amount_paise: number;
  currency: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  gateway_amount_paise: number | null;
  gateway_currency: string | null;
  gateway_captured_at: string | null;
  manual_reconciliation_required: boolean;
  failure_reason: string | null;
  captured_at: string | null;
  refunded_at: string | null;
  created_at: string;
}

interface ReconciliationOutbox {
  id: string;
  topic: string;
  dedupe_key: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
  published_at: string | null;
}

interface ReconciliationQueue {
  payments: ReconciliationPayment[];
  outbox: ReconciliationOutbox[];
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
        <EmptyState title={t("admin.accessRequired")} body={t("admin.accessBody")} />
      </div>
    );
  }
  return <>{children}</>;
}

function AdminConsole() {
  const { t, locale } = useI18n();
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [kyc, setKyc] = useState<KycItem[] | null>(null);
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [bookings, setBookings] = useState<AdminBooking[] | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationQueue | null>(null);
  const [audit, setAudit] = useState<AuditItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [statsBody, kycBody, providerBody, auditBody, bookingBody, reconciliationBody] = await Promise.all([
        api.get<AdminStats>("/api/v1/admin/stats"),
        api.get<KycItem[]>("/api/v1/admin/kyc?status=pending"),
        api.get<Provider[]>("/api/v1/admin/providers?limit=100"),
        api.get<AuditItem[]>("/api/v1/admin/audit?limit=40"),
        api.get<AdminBooking[]>("/api/v1/admin/bookings?limit=50"),
        api.get<ReconciliationQueue>("/api/v1/admin/payments/reconciliation?limit=100"),
      ]);
      setStats(statsBody);
      setKyc(kycBody);
      setProviders(providerBody);
      setAudit(auditBody);
      setBookings(bookingBody);
      setReconciliation(reconciliationBody);
    } catch (caught) {
      setError(errorMessage(caught, t));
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
      setNotice(status === "approved" ? t("admin.kyc.approved") : t("admin.kyc.rejected"));
      await load();
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  async function verify(provider: Provider, verified: boolean) {
    if (
      !verified &&
      !window.confirm(t("admin.confirmUnverify", { name: provider.display_name }))
    ) {
      return;
    }
    setBusy(`verify:${provider.id}`);
    setError(null);
    try {
      await api.post(`/api/v1/admin/providers/${provider.id}/verify`, { verified });
      setNotice(
        t(verified ? "admin.provider.verified" : "admin.provider.unverified", {
          name: provider.display_name,
        }),
      );
      await load();
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader eyebrow={t("admin.eyebrow")} title={t("admin.title")} body={t("admin.subtitle")} />

      {error && <div className="mt-6"><ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("common.retry")} /></div>}
      {notice && <div className="mt-6"><SuccessNotice message={notice} /></div>}

      {stats === null ? (
        error ? null : <div className="mt-8"><LoadingBlock label={t("common.loading")} /></div>
      ) : (
        <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t("admin.stats.users")} value={stats.users} />
          <Stat label={t("admin.stats.providers")} value={stats.providers} hint={t("admin.verifiedCount", { count: stats.verified_providers })} />
          <Stat label={t("admin.stats.bookings")} value={stats.bookings} hint={t("admin.openCount", { count: stats.open_bookings })} />
          <Stat label={t("admin.stats.revenue")} value={formatMoney(stats.captured_revenue_paise)} />
        </div>
      )}

      <section className="mt-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-2xl"><DocIcon className="size-5 text-terracotta" /> {t("admin.kyc.title")}</h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-soft">{t("admin.kyc.note")}</p>
          </div>
          <span className="text-xs text-ink-faint">{t("admin.pendingCount", { count: kyc?.length ?? 0 })}</span>
        </div>
        <div className="mt-4 space-y-3">
          {kyc === null ? (
            error ? null : <LoadingBlock label={t("common.loading")} />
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
                    {t("admin.kyc.identifierLabel")}: {document.identifier_masked ?? t("admin.noIdentifier")} ·{" "}
                    {document.file_key ? `ref ${document.file_key}` : t("admin.kyc.fileUnavailable")} · {formatDateTime(document.created_at)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="teal" loading={busy === `kyc:${document.id}`} onClick={() => void reviewKyc(document, "approved")}>
                    <CheckIcon className="size-3.5" /> {t("admin.approve")}
                  </Button>
                  <Button size="sm" variant="danger" disabled={busy === `kyc:${document.id}`} onClick={() => void reviewKyc(document, "rejected")}>
                    {t("admin.reject")}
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
          <span className="text-xs text-ink-faint">{t("admin.totalCount", { count: providers?.length ?? 0 })}</span>
        </div>
        <div className="mt-4 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[#fbf8f1]">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="border-b border-line text-[11px] uppercase tracking-[0.12em] text-ink-faint">
              <tr>
                <th className="px-4 py-3 font-semibold">{t("admin.table.provider")}</th>
                <th className="hidden px-4 py-3 font-semibold sm:table-cell">{t("admin.table.kind")}</th>
                <th className="hidden px-4 py-3 font-semibold md:table-cell">{t("admin.table.status")}</th>
                <th className="px-4 py-3 text-right font-semibold">{t("admin.table.action")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {providers === null ? (
                <tr><td className="px-4 py-6 text-ink-faint" colSpan={4}>{error ? "—" : t("common.loading")}</td></tr>
              ) : providers.length === 0 ? (
                <tr><td className="px-4 py-6 text-ink-faint" colSpan={4}>{t("admin.noProviders")}</td></tr>
              ) : (
                providers.map((provider) => (
                  <tr key={provider.id}>
                    <td className="px-4 py-3">
                      <p className="font-semibold">{provider.display_name}</p>
                      <p className="text-xs text-ink-faint">{provider.city} · {provider.rating.toFixed(1)} ★</p>
                    </td>
                    <td className="hidden px-4 py-3 sm:table-cell">
                      <Badge>{providerKindLabel(provider.kind, locale)}</Badge>
                    </td>
                    <td className="hidden px-4 py-3 md:table-cell">
                      <StatusBadge status={provider.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      {provider.verified ? (
                        <Button size="sm" variant="ghost" disabled={busy === `verify:${provider.id}`} onClick={() => void verify(provider, false)}>
                          {t("admin.unverify")}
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
        <div className="flex items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl">{t("admin.bookings.title")}</h2>
            <p className="mt-1 text-xs text-ink-soft">{t("admin.bookings.subtitle")}</p>
          </div>
          <span className="text-xs text-ink-faint">{t("admin.totalCount", { count: bookings?.length ?? 0 })}</span>
        </div>
        <div className="mt-4 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[#fbf8f1]">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-line text-[11px] uppercase tracking-[0.12em] text-ink-faint">
              <tr>
                <th className="px-4 py-3 font-semibold">{t("admin.table.booking")}</th>
                <th className="px-4 py-3 font-semibold">{t("admin.table.status")}</th>
                <th className="hidden px-4 py-3 font-semibold sm:table-cell">{t("admin.table.issue")}</th>
                <th className="hidden px-4 py-3 font-semibold md:table-cell">{t("admin.table.customer")}</th>
                <th className="px-4 py-3 text-right font-semibold">{t("admin.table.total")}</th>
                <th className="hidden px-4 py-3 font-semibold lg:table-cell">{t("admin.table.created")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {bookings === null ? (
                <tr><td className="px-4 py-6 text-ink-faint" colSpan={6}>{error ? "—" : t("common.loading")}</td></tr>
              ) : bookings.length === 0 ? (
                <tr><td className="px-4 py-6 text-ink-faint" colSpan={6}>{t("admin.bookings.empty")}</td></tr>
              ) : (
                bookings.map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-3 font-mono text-xs">#{item.id.slice(0, 8)}</td>
                    <td className="px-4 py-3"><StatusBadge status={item.status} /></td>
                    <td className="hidden px-4 py-3 text-ink-soft sm:table-cell">{item.issue_tag ? humanise(item.issue_tag) : "—"}</td>
                    <td className="hidden px-4 py-3 font-mono text-xs text-ink-faint md:table-cell">{item.customer_id.slice(0, 8)}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatMoney(item.total_paise)}</td>
                    <td className="hidden px-4 py-3 text-xs text-ink-faint lg:table-cell">{formatDateTime(item.created_at)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl">{t("admin.reconciliation.title")}</h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-soft">{t("admin.reconciliation.subtitle")}</p>
          </div>
          <Badge tone="warning">{t("admin.reconciliation.readonly")}</Badge>
        </div>

        <div className="mt-4 space-y-4">
          {reconciliation === null ? (
            error ? null : <LoadingBlock label={t("common.loading")} />
          ) : reconciliation.payments.length === 0 && reconciliation.outbox.length === 0 ? (
            <EmptyState title={t("admin.reconciliation.empty")} />
          ) : (
            <>
              <div>
                <h3 className="text-sm font-semibold text-ink-soft">{t("admin.reconciliation.payments")}</h3>
                <div className="mt-2 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[#fbf8f1]">
                  <table className="w-full min-w-[760px] text-left text-sm">
                    <thead className="border-b border-line text-[11px] uppercase tracking-[0.12em] text-ink-faint">
                      <tr>
                        <th className="px-4 py-3 font-semibold">{t("admin.table.booking")}</th>
                        <th className="px-4 py-3 font-semibold">{t("admin.table.status")}</th>
                        <th className="px-4 py-3 text-right font-semibold">{t("admin.reconciliation.amount")}</th>
                        <th className="px-4 py-3 font-semibold">{t("admin.table.gateway")}</th>
                        <th className="px-4 py-3 font-semibold">{t("admin.table.reason")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/70">
                      {reconciliation.payments.map((payment) => (
                        <tr key={payment.id}>
                          <td className="px-4 py-3 font-mono text-xs">
                            #{payment.booking_id.slice(0, 8)}
                            <span className="mt-0.5 block text-[11px] text-ink-faint">{humanise(payment.method)}</span>
                          </td>
                          <td className="px-4 py-3"><StatusBadge status={payment.status} /></td>
                          <td className="px-4 py-3 text-right">
                            <span className="font-semibold">{formatMoney(payment.amount_paise)}</span>
                            {payment.gateway_amount_paise !== null && payment.gateway_amount_paise !== payment.amount_paise && (
                              <span className="mt-0.5 block text-[11px] text-terracotta">
                                {t("admin.reconciliation.gatewayAmount")}: {formatMoney(payment.gateway_amount_paise)}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-ink-soft">
                            {payment.gateway_payment_id || payment.gateway_order_id ? (
                              <>
                                {payment.gateway_order_id && <span className="block break-all">order {payment.gateway_order_id}</span>}
                                {payment.gateway_payment_id && <span className="block break-all">payment {payment.gateway_payment_id}</span>}
                              </>
                            ) : (
                              <span className="text-ink-faint">{t("admin.reconciliation.noGateway")}</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-ink-soft">
                            {payment.failure_reason ? (
                              payment.failure_reason
                            ) : payment.manual_reconciliation_required ? (
                              t("admin.reconciliation.manual")
                            ) : (
                              t("admin.reconciliation.noReason")
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-ink-soft">{t("admin.reconciliation.outbox")}</h3>
                <div className="mt-2 space-y-2">
                  {reconciliation.outbox.length === 0 ? (
                    <p className="text-xs text-ink-faint">{t("admin.reconciliation.empty")}</p>
                  ) : (
                    reconciliation.outbox.map((item) => (
                      <div key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-line bg-[#fbf8f1] px-4 py-2.5 text-sm">
                        <span className="font-mono text-xs text-ink">{item.topic}</span>
                        <span className="text-xs text-ink-faint">
                          {item.dedupe_key ? `${item.dedupe_key} · ` : ""}
                          {item.published_at ? t("admin.reconciliation.published") : t("admin.reconciliation.unpublished")} ·{" "}
                          {formatDateTime(item.created_at)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      <section className="mt-10">
        <div className="mt-4 space-y-2">
          {audit === null ? (
            error ? null : <LoadingBlock label={t("common.loading")} />
          ) : audit.length === 0 ? (
            <EmptyState title={t("admin.audit.empty")} />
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
