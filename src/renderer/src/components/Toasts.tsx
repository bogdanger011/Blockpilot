import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { clsx } from 'clsx'
import { useApp } from '../store'
import { t as tr } from '@shared/i18n'

const ICONS = {
  info: <Info className="size-4 text-info" />,
  success: <CheckCircle2 className="size-4 text-brand" />,
  warning: <AlertTriangle className="size-4 text-warn" />,
  error: <XCircle className="size-4 text-danger" />
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)
  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-[60] flex w-[360px] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={clsx(
            'pointer-events-auto flex items-start gap-3 rounded-xl border bg-[#1f232b]/95 px-3.5 py-3 shadow-xl shadow-black/40 backdrop-blur animate-toast-in',
            t.kind === 'error' ? 'border-danger/30' : 'border-line'
          )}
        >
          <div className="mt-0.5">{ICONS[t.kind]}</div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold">{t.title}</div>
            {t.message && <div className="mt-0.5 text-[12px] break-words text-ink-2 whitespace-pre-line">{t.message}</div>}
          </div>
          <button className="text-ink-3 hover:text-ink" onClick={() => dismiss(t.id)} aria-label={tr(tr("Закрыть"))}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  )
}
