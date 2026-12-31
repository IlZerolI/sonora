import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Check, Copy, Loader2, TriangleAlert, Info, CircleCheck, X } from "lucide-react";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

// ---------------------------------------------------------------- Button
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "ghost" | "subtle" | "danger";
  size?: "sm" | "md";
  busy?: boolean;
  icon?: ReactNode;
}

export function Button({ variant = "ghost", size = "md", busy = false, icon, children, className, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" className={cx("btn", "btn-" + variant, size === "sm" && "btn-sm", className)} disabled={disabled || busy} {...rest}>
      {busy ? <Loader2 size={14} className="spin" aria-hidden /> : icon}
      {children !== undefined && children !== null && <span>{children}</span>}
    </button>
  );
}

// ---------------------------------------------------------------- Card
interface CardProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  tone?: "default" | "accent" | "danger";
}

export function Card({ title, subtitle, icon, actions, children, className, tone = "default" }: CardProps) {
  return (
    <section className={cx("card", tone !== "default" && "card-" + tone, className)}>
      {(title || actions) && (
        <header className="card-head">
          <div className="card-heading">
            {icon && <span className="card-icon">{icon}</span>}
            <div>
              {title && <h2 className="card-title">{title}</h2>}
              {subtitle && <p className="card-subtitle">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

// ---------------------------------------------------------------- Field
interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  children: (id: string) => ReactNode;
  className?: string;
  inline?: boolean;
}

export function Field({ label, hint, children, className, inline }: FieldProps) {
  const id = useId();
  return (
    <div className={cx("field", inline && "field-inline", className)}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- Segmented
interface SegmentedProps<T extends string> {
  options: { value: T; label: string; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
}

export function Segmented<T extends string>({ options, value, onChange, ariaLabel }: SegmentedProps<T>) {
  return (
    <div className="segmented" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          className={cx("segmented-item", value === option.value && "is-active")}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Toggle
interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}

export function Toggle({ checked, onChange, label, hint, disabled }: ToggleProps) {
  return (
    <label className={cx("toggle", disabled && "is-disabled")}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="toggle-track" aria-hidden>
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-text">
        <span className="toggle-label">{label}</span>
        {hint && <span className="toggle-hint">{hint}</span>}
      </span>
    </label>
  );
}

// ---------------------------------------------------------------- Badge
export function Badge({ children, tone = "neutral", title }: { children: ReactNode; tone?: "neutral" | "accent" | "good" | "warn" | "bad" | "info"; title?: string }) {
  return (
    <span className={cx("badge", "badge-" + tone)} title={title}>
      {children}
    </span>
  );
}

// ---------------------------------------------------------------- Notice
export function Notice({ tone = "info", title, children }: { tone?: "info" | "warn" | "bad" | "good"; title?: ReactNode; children?: ReactNode }) {
  const Icon = tone === "warn" || tone === "bad" ? TriangleAlert : tone === "good" ? CircleCheck : Info;
  return (
    <div className={cx("notice", "notice-" + tone)} role={tone === "bad" ? "alert" : undefined}>
      <Icon size={16} aria-hidden />
      <div>
        {title && <strong>{title}</strong>}
        {children && <div className="notice-body">{children}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Stat
export function Stat({ label, value, sub, tone }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: "accent" | "good" | "bad" }) {
  return (
    <div className={cx("stat", tone && "stat-" + tone)}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- EmptyState
export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <div className="empty-body">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- CopyButton
export function CopyButton({ text, label = "Copy", size = "sm" }: { text: string; label?: string; size?: "sm" | "md" }) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | null>(null);
  // Clear the "Copied" timer when the button goes away so it never fires after unmount.
  useEffect(() => () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for browsers without the async clipboard API.
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
      } catch {
        // nothing else we can do
      }
      area.remove();
    }
    setCopied(true);
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    resetTimer.current = window.setTimeout(() => {
      resetTimer.current = null;
      setCopied(false);
    }, 1600);
  };
  return (
    <Button size={size} icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={() => void copy()}>
      {copied ? "Copied" : label}
    </Button>
  );
}

// ---------------------------------------------------------------- Spinner / Loading
export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-row" role="status">
      <Loader2 size={16} className="spin" aria-hidden />
      {label && <span>{label}</span>}
    </div>
  );
}

export function InlineError({ message, onDismiss }: { message: string | null; onDismiss?: () => void }) {
  if (!message) return null;
  return (
    <div className="inline-error" role="alert">
      <TriangleAlert size={14} aria-hidden />
      <span>{message}</span>
      {onDismiss && (
        <button type="button" className="icon-btn" onClick={onDismiss} aria-label="Dismiss error">
          <X size={13} />
        </button>
      )}
    </div>
  );
}

export function KV({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="kv">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function Bar({ value, max = 1, tone = "accent" }: { value: number; max?: number; tone?: "accent" | "info" | "good" | "bad" }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className="bar" aria-hidden>
      <span className={cx("bar-fill", "bar-" + tone)} style={{ width: pct.toFixed(2) + "%" }} />
    </div>
  );
}
