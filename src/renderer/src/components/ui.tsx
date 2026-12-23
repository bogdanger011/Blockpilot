// Small design-system primitives used across the app.
import { clsx } from 'clsx'
import { X, Loader2 } from 'lucide-react'
import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import { t } from '@shared/i18n'

export { clsx as cx }

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'warn' | 'success-solid' | 'danger-solid' | 'warn-solid' | 'info-solid' | 'accent-soft' | 'stop-soft'

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand text-on-brand hover:bg-brand-hover shadow-[0_1px_0_rgb(255_255_255/0.15)_inset] font-semibold',
  secondary: 'bg-elevated text-ink border border-line hover:bg-hover hover:border-line-strong',
  ghost: 'text-ink-2 hover:text-ink hover:bg-elevated',
  danger: 'bg-danger/10 text-danger-ink border border-danger/25 hover:bg-danger/20',
  warn: 'bg-warn/10 text-warn-ink border border-warn/25 hover:bg-warn/20',
  'success-solid': 'bg-brand text-on-brand hover:bg-brand-hover font-semibold border border-transparent [&:disabled:not([data-busy])]:border-line [&:disabled:not([data-busy])]:bg-transparent [&:disabled:not([data-busy])]:text-ink-3',
  'warn-solid': 'bg-[#d4a106] text-[#1a1400] hover:bg-[#e6b10c] font-semibold',
  'danger-solid': 'bg-[#dc3b3b] text-white hover:bg-[#ec4a4a] font-semibold',
  'info-solid': 'bg-info text-white hover:bg-[#4f8ff7] font-semibold',
  // the server controls: START is the solid accent, RELOAD its soft sibling, STOP a soft red — one family in every theme and accent
  'accent-soft': 'bg-brand/14 text-brand-ink border border-brand/35 hover:bg-brand/22 hover:border-brand/55 font-semibold [&:disabled:not([data-busy])]:border-line [&:disabled:not([data-busy])]:bg-transparent [&:disabled:not([data-busy])]:text-ink-3',
  'stop-soft': 'bg-danger/12 text-danger-ink border border-danger/35 hover:bg-danger/20 hover:border-danger/55 font-semibold [&:disabled:not([data-busy])]:border-line [&:disabled:not([data-busy])]:bg-transparent [&:disabled:not([data-busy])]:text-ink-3'
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant
  size?: 'sm' | 'md' | 'lg'
  icon?: ReactNode
  loading?: boolean
}) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      // a button busy with its own action keeps its colour while it spins
      data-busy={loading || undefined}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg transition-all duration-150 select-none whitespace-nowrap',
        loading ? 'active:translate-y-px' : 'disabled:opacity-45 active:translate-y-px',
        size === 'sm' && 'h-7 px-2.5 text-[12px]',
        size === 'md' && 'h-8 px-3 text-[12.5px]',
        size === 'lg' && 'h-9 px-4 text-[13px]',
        VARIANTS[variant],
        className
      )}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : icon}
      {children}
    </button>
  )
}

export function IconButton({
  title,
  className,
  children,
  active,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string; active?: boolean }) {
  return (
    <button
      {...rest}
      title={title}
      aria-label={title}
      className={clsx(
        'inline-flex size-8 items-center justify-center rounded-lg border border-line bg-elevated text-ink-2 transition-colors',
        'hover:bg-hover hover:text-ink disabled:opacity-40',
        active && 'border-brand/40 text-brand',
        className
      )}
    >
      {children}
    </button>
  )
}

type Tone = 'green' | 'yellow' | 'red' | 'blue' | 'violet' | 'gray' | 'cyan'
const TONES: Record<Tone, string> = {
  green: 'bg-brand/12 text-brand-ink border-brand/25',
  yellow: 'bg-warn/12 text-warn-ink border-warn/25',
  red: 'bg-danger/12 text-danger-ink border-danger/25',
  blue: 'bg-info/12 text-info-ink border-info/25',
  violet: 'bg-violet/12 text-violet-ink border-violet/25',
  cyan: 'bg-cyan-500/12 text-cyan-300 border-cyan-500/25',
  gray: 'bg-fg/5 text-ink-2 border-fg/10'
}

export function Badge({ tone = 'gray', children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={clsx(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-[1px] text-[10.5px] font-semibold uppercase tracking-wide',
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  )
}

export function Toggle({
  checked,
  onChange,
  disabled,
  title
}: {
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-200 disabled:opacity-40',
        checked ? 'bg-brand' : 'bg-[#3a404b]'
      )}
    >
      <span
        className={clsx(
          'inline-block size-4 rounded-full bg-white shadow transition-transform duration-200',
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]'
        )}
      />
    </button>
  )
}

export function Card({
  title,
  subtitle,
  icon,
  actions,
  children,
  className,
  bodyClassName
}: {
  title?: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
}) {
  return (
    <section className={clsx('flex min-h-0 flex-col rounded-xl border border-line bg-panel shadow-[0_1px_0_rgb(255_255_255/0.03)_inset]', className)}>
      {(title || actions) && (
        <header className="flex items-center gap-3 border-b border-line-soft px-4 py-3">
          {icon && <span className="text-brand">{icon}</span>}
          <div className="min-w-24 flex-1">
            <h3 className="truncate text-[13.5px] font-semibold text-ink">{title}</h3>
            {subtitle && <p className="truncate text-[11.5px] text-ink-3">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
        </header>
      )}
      <div className={clsx('min-h-0 flex-1', bodyClassName)}>{children}</div>
    </section>
  )
}

/** `w-full` unless the caller sets its own width (no tailwind-merge needed). */
const hasWidth = (c?: string) => /(^|\s)w-/.test(c ?? '')

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...rest}
      className={clsx(
        hasWidth(className) ? 'shrink-0' : 'w-full',
        'h-8 min-w-0 rounded-lg border border-line bg-input px-2.5 text-[12.5px] text-ink placeholder:text-ink-3',
        'transition-colors focus:border-brand/60 focus:outline-none',
        className
      )}
    />
  )
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...rest}
      className={clsx(
        hasWidth(className) ? 'shrink-0' : 'w-full',
        'h-8 min-w-0 rounded-lg border border-line bg-input px-2 text-[12.5px] text-ink focus:border-brand/60 focus:outline-none',
        className
      )}
    >
      {children}
    </select>
  )
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={clsx('flex flex-col gap-1.5', className)}>
      <span className="text-[11.5px] font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-ink-3">{hint}</span>}
    </label>
  )
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer,
  width = 520
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  children: ReactNode
  footer?: ReactNode
  width?: number
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6 backdrop-blur-[2px] animate-fade-in"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="flex max-h-full w-full flex-col rounded-2xl border border-line bg-panel shadow-2xl shadow-black/50 animate-pop-in"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
      >
        <header className="flex items-start gap-3 px-5 pt-4 pb-3">
          {icon && <div className="mt-0.5 flex size-8 items-center justify-center rounded-lg bg-brand/12 text-brand">{icon}</div>}
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold">{title}</h2>
            {subtitle && <p className="mt-0.5 text-[12px] text-ink-3">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink" aria-label={t("Закрыть")}>
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line-soft px-5 py-3">{footer}</footer>}
      </div>
    </div>
  )
}

export function Drawer({ open, onClose, children, width = 520 }: { open: boolean; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40 animate-fade-in" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside
        className="flex h-full flex-col border-l border-line bg-panel shadow-2xl shadow-black/60 animate-slide-in"
        style={{ width, maxWidth: '92vw' }}
      >
        {children}
      </aside>
    </div>
  )
}

export function ProgressBar({ value, tone = 'green', className }: { value: number; tone?: 'green' | 'yellow' | 'red' | 'blue' | 'violet'; className?: string }) {
  const color = { green: 'bg-brand', yellow: 'bg-warn', red: 'bg-danger', blue: 'bg-info', violet: 'bg-violet' }[tone]
  return (
    <div className={clsx('h-1.5 w-full overflow-hidden rounded-full bg-fg/8', className)}>
      <div className={clsx('h-full rounded-full transition-[width] duration-300', color)} style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  onChange,
  options
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode; count?: number }[]
}) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-input p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] transition-colors',
            value === o.value ? 'bg-elevated text-ink shadow-sm' : 'text-ink-3 hover:text-ink-2'
          )}
        >
          {o.label}
          {o.count !== undefined && <span className="rounded bg-fg/8 px-1 text-[10.5px] text-ink-2">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function EmptyState({ icon, title, text, action }: { icon: ReactNode; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center animate-fade-in">
      <div className="mb-1 flex size-11 items-center justify-center rounded-xl bg-elevated text-ink-3">{icon}</div>
      <div className="text-[13.5px] font-semibold text-ink">{title}</div>
      {text && <div className="max-w-sm text-[12px] text-ink-3">{text}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx('size-4 animate-spin text-ink-3', className)} />
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-elevated px-1 font-mono text-[10.5px] text-ink-2">{children}</kbd>
}
