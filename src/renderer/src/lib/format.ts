import { dateLocale, t } from '@shared/i18n'
export { formatBytes, formatDuration } from '@shared/minecraft'

export function timeAgo(ts?: number, now = Date.now()): string {
  if (!ts) return '—'
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 45) return t("только что")
  const m = Math.round(s / 60)
  if (m < 60) return t("{0} мин назад", m)
  const h = Math.round(m / 60)
  if (h < 24) return t("{0} ч назад", h)
  const d = Math.round(h / 24)
  if (d < 30) return t("{0} дн назад", d)
  return new Date(ts).toLocaleDateString(dateLocale())
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString(dateLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** Minecraft ticks (20/s) → "12ч 5м". */
export function formatTicks(ticks: number): string {
  const min = Math.floor(ticks / 20 / 60)
  const h = Math.floor(min / 60)
  if (h > 0) return t("{0}ч {1}м", h, min % 60)
  return t("{0}м", min)
}

export function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}K`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(Math.round(n))
}

export function shortUuid(uuid?: string): string {
  return uuid ? `${uuid.slice(0, 8)}…${uuid.slice(-4)}` : '—'
}
