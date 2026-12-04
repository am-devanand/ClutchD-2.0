import Link from "next/link";
import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { humanise, statusTone, type Tone } from "@/lib/format";
import { statusLabel, type Locale, type StatusKind } from "@clutchd/domain";

const buttonBase =
  "inline-flex items-center justify-center gap-2 rounded-full font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-55";

const buttonVariants = {
  primary: "bg-terracotta text-[#fff8ef] hover:bg-terracotta-dark",
  secondary: "border border-ink/25 bg-transparent text-ink hover:border-ink hover:bg-ink/5",
  teal: "bg-teal text-[#f0faf6] hover:bg-[#0a463f]",
  ghost: "text-ink-soft hover:bg-ink/5 hover:text-ink",
  danger: "border border-terracotta/40 text-terracotta hover:bg-terracotta hover:text-[#fff8ef]",
} as const;

const buttonSizes = {
  sm: "px-3.5 py-1.5 text-sm",
  md: "px-5 py-2.5 text-sm",
  lg: "px-7 py-3.5 text-base",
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
  "w-full rounded-xl border border-line bg-[#fbf8f1] px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint/70 transition-colors focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/15 disabled:opacity-60";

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
        <p className="text-xs text-terracotta">{error}</p>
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
  return <select className={`${fieldBase} ${className}`.trim()} {...props} />;
}

export function Textarea({
  className = "",
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${fieldBase} min-h-24 resize-y ${className}`.trim()} {...props} />;
}

export function Card({
  children,
  className = "",
  as: Tag = "div",
  ...props
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "section" | "article" | "li";
} & HTMLAttributes<HTMLElement>) {
  return (
    <Tag
      className={`rounded-[var(--radius-card)] border border-line bg-[#fbf8f1] shadow-[var(--shadow-card)] ${className}`.trim()}
      {...props}
    >
      {children}
    </Tag>
  );
}

const toneClasses: Record<Tone, string> = {
  neutral: "border-line bg-ink/5 text-ink-soft",
  progress: "border-teal/25 bg-teal-soft text-teal",
  success: "border-moss/30 bg-[#e6ecd8] text-[#41501f]",
  warning: "border-[#c9973c]/35 bg-[#f6e9cd] text-[#7a5410]",
  danger: "border-terracotta/30 bg-[#f7dfd5] text-terracotta-dark",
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
    label ??
    (kind
      ? statusLabel(kind, status, locale)
      : humanise(status));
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
      className="flex items-center gap-3 rounded-2xl border border-line bg-[#fbf8f1] px-5 py-8 text-sm text-ink-soft"
    >
      <Spinner className="size-4 text-teal" />
      {label}
    </div>
  );
}

export function SuccessNotice({ message }: { message: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-2xl border border-moss/30 bg-[#e6ecd8] px-4 py-3 text-sm text-[#41501f]"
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
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-terracotta/30 bg-[#f9e6dc] px-4 py-3 text-sm text-terracotta-dark"
    >
      <span>{message}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="font-semibold underline underline-offset-2">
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
}: {
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-[var(--radius-card)] border border-dashed border-line bg-transparent px-6 py-12 text-center">
      <h3 className="text-xl">{title}</h3>
      {body && <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-ink-soft">{body}</p>}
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
      <h2 className="text-3xl leading-tight sm:text-4xl">{title}</h2>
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
    <div className="flex flex-wrap items-end justify-between gap-5 border-b border-line pb-7">
      <div className="max-w-2xl">
        {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
        <h1 className="text-4xl leading-tight sm:text-5xl">{title}</h1>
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
    <div className="rounded-2xl border border-line bg-[#fbf8f1] px-5 py-4">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">{label}</p>
      <p className="mt-1 font-display text-2xl text-ink">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-faint">{hint}</p>}
    </div>
  );
}
