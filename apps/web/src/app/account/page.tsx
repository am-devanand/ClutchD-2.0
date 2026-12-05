"use client";

/**
 * Account.
 *
 * The customer-facing home for the account functionality that already existed:
 * profile, language, the signed-in device list (`/me/sessions`), notifications
 * (`/me/notifications` with read/unread state) and the links into the provider
 * console and admin that were previously only in the old header.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, asList, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { formatDateTime } from "@/lib/format";
import { canAccessAdmin, canOpenProviderConsole, hasRole } from "@/lib/navigation";
import { CustomerScreen } from "@/components/app/app-shell";
import {
  Badge,
  Button,
  Card,
  ErrorNotice,
  SectionTitle,
  Skeleton,
  Spinner,
} from "@/components/ui";
import {
  ArrowIcon,
  BellDotIcon,
  CheckIcon,
  PinIcon,
  ShieldIcon,
  SparkIcon,
  UserIcon,
} from "@/components/icons";

interface SessionRow {
  id: string;
  current: boolean;
  user_agent: string | null;
  ip_address: string | null;
  created_at: string;
  expires_at: string;
}

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  booking_id: string | null;
  read: boolean;
  created_at: string;
}

export default function AccountPage() {
  return (
    <CustomerScreen>
      <AccountScreen />
    </CustomerScreen>
  );
}

function AccountScreen() {
  const { t, locale, setLocale } = useI18n();
  const { user, logout } = useSession();
  const router = useRouter();

  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotificationRow[] | null>(null);
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    api
      .get<SessionRow[]>("/api/v1/me/sessions")
      .then((list) => {
        list = asList<SessionRow>(list);
        if (active) setSessions(list);
      })
      .catch((caught) => {
        if (active) {
          setSessions([]);
          setSessionsError(errorMessage(caught, t));
        }
      });
    api
      .get<NotificationRow[]>("/api/v1/me/notifications?limit=20")
      .then((list) => {
        if (active) setNotifications(asList<NotificationRow>(list));
      })
      .catch((caught) => {
        if (active) {
          setNotifications([]);
          setNotificationsError(errorMessage(caught, t));
        }
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  async function revoke(sessionId: string) {
    setBusy(sessionId);
    try {
      await api.del(`/api/v1/me/sessions/${sessionId}`);
      setSessions((current) => (current ?? []).filter((item) => item.id !== sessionId));
    } catch (caught) {
      setSessionsError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  async function markRead(notificationId: string) {
    setBusy(notificationId);
    try {
      await api.post(`/api/v1/me/notifications/${notificationId}/read`);
      setNotifications((current) =>
        (current ?? []).map((item) =>
          item.id === notificationId ? { ...item, read: true } : item,
        ),
      );
    } catch (caught) {
      setNotificationsError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  async function markAllRead() {
    setBusy("all");
    try {
      await api.post("/api/v1/me/notifications/read-all");
      setNotifications((current) => (current ?? []).map((item) => ({ ...item, read: true })));
    } catch (caught) {
      setNotificationsError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  async function signOut() {
    setBusy("logout");
    await logout();
    router.push("/login");
  }

  const unread = (notifications ?? []).filter((item) => !item.read).length;
  const localeTag = locale === "ta" ? "ta-IN" : "en-IN";

  return (
    <div className="app-width space-y-4 py-4">
      <header>
        <p className="eyebrow">{t("account.title")}</p>
        <h1 className="mt-1 text-2xl font-semibold leading-tight text-ink">{t("account.title")}</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">{t("account.subtitle")}</p>
      </header>

      {/* Location disclosure. Deliberately concrete about what leaves the
          device and what does not — an honest notice is worth more than a
          reassuring one that is not true. */}
      <section aria-labelledby="account-privacy" data-testid="account-privacy">
        <Card tone="surface" className="space-y-2 p-4">
          <div className="flex items-center gap-2">
            <span className="grid size-8 place-items-center rounded-xl bg-electric-soft text-electric">
              <PinIcon className="size-4" />
            </span>
            <h2 id="account-privacy" className="text-[13.5px] font-semibold text-ink">
              {t("account.privacy.title")}
            </h2>
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-soft">
            {t("account.privacy.body")}
          </p>
          <p className="text-[11.5px] leading-relaxed text-ink-soft">
            {t("account.privacy.geocoding")}
          </p>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">
            {t("account.privacy.limits")}
          </p>
        </Card>
      </section>

      {/* Profile */}
      <Card className="p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(150deg,#2f6dff,#1b48d1)] text-lg font-bold text-white">
            {(user?.full_name ?? "C").slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[15px] font-semibold text-ink">{user?.full_name}</h2>
            <p className="truncate text-[11.5px] text-ink-faint">{user?.email}</p>
          </div>
          <Badge tone={hasRole(user, "admin") ? "progress" : "neutral"}>
            <ShieldIcon className="size-2.5" />
            {user?.roles?.[0] ?? "customer"}
          </Badge>
        </div>
        <dl className="mt-3 grid gap-2 border-t border-line/70 pt-3 text-[11.5px] sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-ink-faint">{t("account.email")}</dt>
            <dd className="truncate font-semibold text-ink">{user?.email}</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-ink-faint">{t("account.phone")}</dt>
            <dd className="truncate font-semibold text-ink">{user?.phone ?? "—"}</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-ink-faint">{t("account.roles")}</dt>
            <dd className="truncate font-semibold text-ink">
              {user?.roles?.join(" · ") || "customer"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-ink-faint">{t("account.language")}</dt>
            <dd className="flex gap-1">
              {(["en", "ta"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setLocale(value)}
                  aria-pressed={locale === value}
                  className={`min-h-8 rounded-full px-2.5 text-[11px] font-semibold transition-colors ${
                    locale === value
                      ? "bg-royal text-white"
                      : "bg-white/70 text-ink-soft ring-1 ring-line-strong/70"
                  }`}
                >
                  {value === "en" ? t("locale.en") : t("locale.ta")}
                </button>
              ))}
            </dd>
          </div>
        </dl>
      </Card>

      {/* Role destinations */}
      {(canOpenProviderConsole(user) || canAccessAdmin(user)) && (
        <div className="grid gap-2 sm:grid-cols-2">
          {canOpenProviderConsole(user) && (
            <Link href="/provider" className="flex items-center gap-2.5 rounded-2xl border border-line/80 bg-white/65 p-3.5 hover:border-electric/35">
              <span className="grid size-9 place-items-center rounded-xl bg-electric-soft text-electric">
                <SparkIcon className="size-4" />
              </span>
              <span className="text-[12px] font-semibold text-ink">{t("account.provider")}</span>
              <ArrowIcon className="ms-auto size-4 text-ink-faint" />
            </Link>
          )}
          {canAccessAdmin(user) && (
            <Link href="/admin" className="flex items-center gap-2.5 rounded-2xl border border-line/80 bg-white/65 p-3.5 hover:border-electric/35">
              <span className="grid size-9 place-items-center rounded-xl bg-royal text-white">
                <ShieldIcon className="size-4" />
              </span>
              <span className="text-[12px] font-semibold text-ink">{t("account.admin")}</span>
              <ArrowIcon className="ms-auto size-4 text-ink-faint" />
            </Link>
          )}
        </div>
      )}

      {/* Notifications */}
      <section className="space-y-2">
        <SectionTitle
          title={t("account.notifications")}
          hint={unread > 0 ? t("account.unread", { count: unread }) : undefined}
          action={
            unread > 0 ? (
              <Button size="xs" variant="secondary" onClick={() => void markAllRead()} loading={busy === "all"}>
                {t("account.markAllRead")}
              </Button>
            ) : undefined
          }
        />
        {notificationsError && <ErrorNotice message={notificationsError} />}
        {notifications === null ? (
          <Card className="space-y-2 p-3.5">
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-3/4" />
          </Card>
        ) : notifications.length === 0 ? (
          <Card tone="surface" className="p-3.5 text-center text-[11.5px] text-ink-faint">
            {t("account.notificationsEmpty")}
          </Card>
        ) : (
          <div className="space-y-2">
            {notifications.map((item) => (
              <Card
                key={item.id}
                className={`flex items-start gap-2.5 p-3 ${item.read ? "" : "border-electric/30 bg-electric-soft/30"}`}
              >
                <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-white/80 text-electric">
                  <BellDotIcon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-semibold text-ink">{item.title}</p>
                  {item.body && (
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-ink-soft">
                      {item.body}
                    </p>
                  )}
                  <p className="metric mt-1 text-[10px] text-ink-faint">
                    {formatDateTime(item.created_at, localeTag)}
                  </p>
                </div>
                {!item.read && (
                  <button
                    type="button"
                    onClick={() => void markRead(item.id)}
                    disabled={busy === item.id}
                    className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full bg-white/80 px-2.5 text-[10px] font-semibold text-royal ring-1 ring-electric/25"
                  >
                    {busy === item.id ? <Spinner className="size-3" /> : <CheckIcon className="size-3" />}
                    {t("common.done")}
                  </button>
                )}
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Sessions */}
      <section className="space-y-2">
        <SectionTitle title={t("account.sessions")} />
        {sessionsError && <ErrorNotice message={sessionsError} />}
        {sessions === null ? (
          <Card className="space-y-2 p-3.5">
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </Card>
        ) : sessions.length === 0 ? (
          <Card tone="surface" className="p-3.5 text-center text-[11.5px] text-ink-faint">
            {t("account.sessionsEmpty")}
          </Card>
        ) : (
          <div className="space-y-2">
            {sessions.map((item) => (
              <Card key={item.id} className="flex items-center gap-2.5 p-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-white/80 text-ink-soft ring-1 ring-line/70">
                  <UserIcon className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[11.5px] font-semibold text-ink">
                    {item.user_agent?.slice(0, 48) ?? "—"}
                  </p>
                  <p className="metric text-[10px] text-ink-faint">
                    {formatDateTime(item.created_at, localeTag)}
                    {item.ip_address ? ` · ${item.ip_address}` : ""}
                  </p>
                </div>
                {item.current ? (
                  <Badge tone="success">{t("account.sessionCurrent")}</Badge>
                ) : (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void revoke(item.id)}
                    loading={busy === item.id}
                  >
                    {t("account.sessionRevoke")}
                  </Button>
                )}
              </Card>
            ))}
          </div>
        )}
      </section>

      <Button variant="danger" className="w-full" onClick={() => void signOut()} loading={busy === "logout"}>
        {t("account.signOut")}
      </Button>
      <div className="flex justify-center pb-2">
        <button
          type="button"
          onClick={() => setReloadKey((value) => value + 1)}
          className="text-[11px] font-semibold text-electric hover:underline"
        >
          {t("common.refresh")}
        </button>
      </div>
    </div>
  );
}
