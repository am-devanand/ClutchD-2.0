"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Booking } from "@clutchd/contracts";
import { bookingStatusLabel, getIssueTag, getService, labelFor } from "@clutchd/domain";
import { api, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatDate, formatMoney } from "@/lib/format";
import { AuthGuard } from "@/components/auth-guard";
import { Card, EmptyState, ErrorNotice, LoadingBlock, PageHeader, StatusBadge } from "@/components/ui";
import { ArrowIcon, WrenchIcon } from "@/components/icons";

type Role = "customer" | "provider";
type Filter = "all" | "active" | "closed";

const ACTIVE = new Set(["searching", "assigned", "en_route", "in_progress", "payment_pending"]);

export default function BookingsPage() {
  return (
    <AuthGuard>
      <Bookings />
    </AuthGuard>
  );
}

function Bookings() {
  const { t, locale } = useI18n();
  const [role, setRole] = useState<Role>("customer");
  const [filter, setFilter] = useState<Filter>("all");
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load(currentRole: Role) {
    setBookings(null);
    setError(null);
    try {
      const list = await api.get<Booking[]>(`/api/v1/bookings?as_role=${currentRole}&limit=50`);
      setBookings(list);
    } catch (caught) {
      setError(errorMessage(caught));
      setBookings([]);
    }
  }

  useEffect(() => {
    void load(role);
  }, [role]);

  const visible = useMemo(() => {
    if (!bookings) return [];
    if (filter === "all") return bookings;
    if (filter === "active") return bookings.filter((booking) => ACTIVE.has(booking.status));
    return bookings.filter((booking) => !ACTIVE.has(booking.status));
  }, [bookings, filter]);

  function issueLabel(booking: Booking): string {
    const tag = getIssueTag(booking.issue_tag);
    if (tag) return labelFor(tag, locale);
    const service = getService(booking.service_id);
    if (service) return labelFor(service, locale);
    return t("booking.issue");
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader
        eyebrow={t("home.eyebrow")}
        title={t("bookings.title")}
        body={t("bookings.subtitle")}
        actions={
          <Link href="/book" className="inline-flex items-center gap-2 rounded-full bg-terracotta px-5 py-2.5 text-sm font-semibold text-[#fff8ef] hover:bg-terracotta-dark">
            <WrenchIcon className="size-4" /> {t("nav.book")}
          </Link>
        }
      />

      <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex rounded-full border border-line bg-[#fbf8f1] p-1">
          {(["customer", "provider"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setRole(value)}
              aria-pressed={role === value}
              className={`rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ${
                role === value ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"
              }`}
            >
              {value === "customer" ? t("bookings.asCustomer") : t("bookings.asProvider")}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1 text-xs">
          {(["all", "active", "closed"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={`rounded-full px-3 py-1.5 font-semibold capitalize transition-colors ${
                filter === value ? "bg-ink/10 text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              {value}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="mt-5"><ErrorNotice message={error} onRetry={() => void load(role)} retryLabel={t("common.retry")} /></div>}

      <div className="mt-5 space-y-3">
        {bookings === null ? (
          <LoadingBlock label={t("common.loading")} />
        ) : visible.length === 0 ? (
          <EmptyState
            title={t("bookings.empty")}
            body={role === "customer" ? t("dashboard.noBookings") : t("provider.noJobs")}
            action={
              role === "customer" ? (
                <Link href="/book" className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper hover:bg-ink-soft">
                  {t("nav.book")} <ArrowIcon className="size-4" />
                </Link>
              ) : (
                <Link href="/provider" className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper hover:bg-ink-soft">
                  {t("nav.provider")} <ArrowIcon className="size-4" />
                </Link>
              )
            }
          />
        ) : (
          visible.map((booking) => (
            <Link key={booking.id} href={`/bookings/${booking.id}`} className="group block">
              <Card className="px-5 py-4 transition-colors group-hover:border-ink/35">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg leading-tight">{issueLabel(booking)}</h2>
                      <StatusBadge status={booking.status} label={bookingStatusLabel(booking.status, locale)} />
                    </div>
                    <p className="mt-1 text-xs text-ink-faint">
                      #{booking.id.slice(0, 8)} · {formatDate(booking.created_at, locale === "ta" ? "ta-IN" : "en-IN")}
                      {booking.address ? ` · ${booking.address}` : ""}
                    </p>
                    {booking.description && <p className="mt-2 line-clamp-1 text-sm text-ink-soft">{booking.description}</p>}
                  </div>
                  <div className="flex items-center gap-5">
                    <div className="text-right">
                      <p className="font-display text-xl">{formatMoney(booking.total_paise)}</p>
                      <p className="text-[11px] text-ink-faint">{booking.currency}</p>
                    </div>
                    <ArrowIcon className="size-4 text-ink-faint transition-transform group-hover:translate-x-1" />
                  </div>
                </div>
              </Card>
            </Link>
          ))
        )}
      </div>
    </div>
  );
}
