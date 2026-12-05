import Link from "next/link";
import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { humanise, statusTone, type Tone } from "@/lib/format";
import { statusLabel, type Locale, type StatusKind } from "@clutchd/domain";

/* ────────────────────────────────────────────────────────────────────────
 * Shared primitives.
 *
 * Everything visual in the customer app composes these. The palette, radii,
 * shadows and motion curves come from `globals.css` tokens so a screen cannot
 * drift from the design system.
 * ────────────────────────────────────────────────────────────────────── */

const buttonBase =
  "relative inline-flex select-none items-center justify-center gap-2 rounded-full font-semibold tracking-[-0.01em] transition-[transform,background-color,border-color,color,box-shadow] duration-200 ease-[var(--ease-app)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-55 disabled:active:scale-100";

const buttonVariants = {
  primary:
    "bg-[linear-gradient(150deg,#2f6dff_0%,#1b48d1_100%)] text-white shadow-[0_12px_26px_-14px_rgba(37,99,255,0.9)] hover:brightness-[1.06]",
  secondary:
    "border border-line-strong bg-white/85 text-ink shadow-[0_2px_10px_-6px_rgba(10,27,61,0.4)] backdrop-blur hover:border-electric/45 hover:text-royal",
  teal:
    "bg-[linear-gradient(150deg,#0f3f9e,#0b2a5b)] text-white hover:brightness-110",
  ghost: "text-ink-soft hover:bg-royal/6 hover:text-royal",
  glass:
    "border border-white/70 bg-white/65 text-royal shadow-[0_10px_26px_-18px_rgba(7,27,60,0.7)] backdrop-blur-md hover:bg-white/85",
  inverse: "bg-white text-royal hover:bg-ice",
  danger:
    "border border-danger/30 bg-danger-soft/60 text-danger hover:bg-danger hover:text-white",
} as const;

const buttonSizes = {
  xs: "min-h-8 px-3 py-1 text-xs",
  sm: "min-h-9 px-3.5 py-1.5 text-sm",
  md: "min-h-11 px-5 py-2.5 text-sm",
  lg: "min-h-13 px-7 py-3.5 text-base",
} as const;

export type ButtonVariant = keyof typeof buttonVariants;

export function buttonClass(
  variant: ButtonVariant = "primary",
  size: keyof typeof buttonSizes = "md",
  extra = "",
): string {
  return `${buttonBase} ${buttonVariants[variant]} ${buttonSizes[size]} ${extra}`.trim();
}

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  loading = false,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: keyof typeof buttonSizes;
  loading?: boolean;
}) {
  return (
    <button
      className={buttonClass(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <Spinner className="size-3.5" />}
      {children}
    </button>
  );
}

export function ButtonLink({
  href,
  variant = "primary",
  size = "md",
  className = "",
  children,
}: {
  href: string;
  variant?: ButtonVariant;
  size?: keyof typeof buttonSizes;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={buttonClass(variant, size, className)}>
      {children}
    </Link>
  );
}

const fieldBase =
  "w-full min-h-11 rounded-2xl border border-line-strong/80 bg-white/90 px-3.5 py-2.5 text-sm text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] placeholder:text-ink-faint/80 transition-[border-color,box-shadow] duration-200 focus:border-electric focus:outline-none focus:ring-4 focus:ring-electric/12 disabled:opacity-60";

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-xs font-semibold tracking-wide text-ink-soft">
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-xs font-medium text-danger">{error}</p>
      ) : hint ? (
        <p className="text-xs text-ink-faint">{hint}</p>
      ) : null}
    </div>
  );
}

export function Input({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${fieldBase} ${className}`.trim()} {...props} />;
}

export function Select({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${fieldBase} appearance-none pe-9 ${className}`.trim()} {...props} />;
}

export function Textarea({
  className = "",
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${fieldBase} min-h-24 resize-y ${className}`.trim()} {...props} />;
}

/**
 * `glass` is the default because the customer app layers translucent surfaces
 * over the aurora background. Pass `surface` where long text sits on the card
 * and a blur would reduce contrast.
 */
export function Card({
  children,
  className = "",
  as: Tag = "div",
  tone = "glass",
  ...props
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "section" | "article" | "li";
  tone?: "glass" | "surface" | "royal" | "electric" | "plain";
} & HTMLAttributes<HTMLElement>) {
  const tones = {
    glass: "glass",
    surface: "surface",
    royal: "royal-panel",
    electric: "electric-panel",
    plain: "border border-white/60 bg-white/45 backdrop-blur-sm",
  } as const;
  return (
    <Tag
      className={`rounded-[var(--radius-card)] ${tones[tone]} ${className}`.trim()}
      {...props}
    >
      {children}
    </Tag>
  );
}

export function GlassCard({
  children,
  className = "",
  ...props
}: { children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`glass-strong rounded-[var(--radius-card)] ${className}`.trim()} {...props}>
      {children}
    </div>
  );
}

const toneClasses: Record<Tone, string> = {
  neutral: "border-line-strong/70 bg-white/70 text-ink-soft",
  progress: "border-electric/25 bg-electric-soft/80 text-royal",
  success: "border-ok/25 bg-ok-soft text-ok",
  warning: "border-warn/25 bg-warn-soft text-warn",
  danger: "border-danger/25 bg-danger-soft text-danger",
};

export function Badge({
  children,
  tone = "neutral",
  className = "",
}: {
  children: ReactNode;
  tone?: Tone;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-wide ${toneClasses[tone]} ${className}`.trim()}
    >
      {children}
    </span>
  );
}

export function StatusBadge({
  status,
  label,
  kind,
  locale = "en",
}: {
  status: string | null | undefined;
  /** Already-localised label. Takes precedence over ``kind``. */
  label?: string;
  /** Registry to resolve ``status`` from when no explicit label is supplied. */
  kind?: StatusKind;
  locale?: Locale;
}) {
  const text =
    label ?? (kind ? statusLabel(kind, status, locale) : humanise(status));
  return (
    <Badge tone={statusTone(status)}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {text || "—"}
    </Badge>
  );
}

export function Spinner({ className = "size-5" }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
    />
  );
}

export function LoadingBlock({ label = "Loading…" }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="glass flex items-center gap-3 rounded-[var(--radius-card)] px-5 py-8 text-sm text-ink-soft"
    >
      <Spinner className="size-4 text-electric" />
      {label}
    </div>
  );
}

/** A layout-preserving skeleton for premium loading states. */
export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`shimmer block rounded-xl bg-[#e9f0fc] ${className}`.trim()}
    />
  );
}

export function SkeletonCard({ lines = 2 }: { lines?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="glass-strong rounded-[var(--radius-card)] p-5"
    >
      <Skeleton className="h-4 w-28" />
      <Skeleton className="mt-3 h-6 w-2/3" />
      {Array.from({ length: lines }).map((_, index) => (
        <Skeleton key={index} className="mt-2 h-3 w-full" />
      ))}
      <Skeleton className="mt-4 h-10 w-full rounded-full" />
    </div>
  );
}

export function SuccessNotice({ message }: { message: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-2xl border border-ok/25 bg-ok-soft px-4 py-3 text-sm text-ok"
    >
      {message}
    </div>
  );
}

export function ErrorNotice({
  message,
  onRetry,
  retryLabel = "Try again",
}: {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger"
    >
      <span>{message}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="font-semibold underline underline-offset-2"
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  body,
  action,
  icon,
}: {
  title: string;
  body?: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-white/55 px-6 py-12 text-center backdrop-blur-sm">
      {icon && (
        <span className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-electric-soft text-electric">
          {icon}
        </span>
      )}
      <h3 className="text-lg font-semibold text-ink">{title}</h3>
      {body && (
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-ink-soft">{body}</p>
      )}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function SectionHeading({
  eyebrow,
  title,
  body,
  className = "",
}: {
  eyebrow?: string;
  title: string;
  body?: string;
  className?: string;
}) {
  return (
    <div className={`max-w-2xl ${className}`.trim()}>
      {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
      <h2 className="text-2xl leading-tight sm:text-3xl">{title}</h2>
      {body && <p className="mt-3 text-base leading-relaxed text-ink-soft">{body}</p>}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  body,
  actions,
}: {
  eyebrow?: string;
  title: string;
  body?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-5 border-b border-line/80 pb-7">
      <div className="max-w-2xl">
        {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
        <h1 className="text-3xl leading-tight sm:text-4xl">{title}</h1>
        {body && <p className="mt-3 text-base leading-relaxed text-ink-soft">{body}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </div>
  );
}

export function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
}) {
  return (
    <div className="glass rounded-2xl px-4 py-3.5">
      <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-faint">{label}</p>
      <p className="metric mt-1 text-xl font-semibold text-ink">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-faint">{hint}</p>}
    </div>
  );
}

/** A compact selectable filter/option chip. */
export function Chip({
  active = false,
  children,
  className = "",
  ...props
}: {
  active?: boolean;
  children: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 ${
        active
          ? "border-transparent bg-royal text-white shadow-[0_10px_20px_-14px_rgba(7,27,60,0.9)]"
          : "border-line-strong/70 bg-white/70 text-ink-soft hover:border-electric/40 hover:text-royal"
      } ${className}`.trim()}
      {...props}
    >
      {children}
    </button>
  );
}

/** Section title with an optional trailing action, used on every app screen. */
export function SectionTitle({
  title,
  hint,
  action,
  className = "",
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex items-end justify-between gap-4 ${className}`.trim()}>
      <div className="min-w-0">
        <h2 className="text-lg font-semibold leading-tight text-ink">{title}</h2>
        {hint && <p className="mt-0.5 text-xs text-ink-faint">{hint}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
