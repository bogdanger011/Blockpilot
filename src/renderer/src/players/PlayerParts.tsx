// Reusable cells for player tables and the player drawer.
import type { ReactElement } from 'react'
import { Signal } from 'lucide-react'
import { clsx } from 'clsx'
import type { PlayerInfo } from '@shared/types'
import { dimensionLabel, formatDuration } from '@shared/minecraft'
import { Badge } from '../components/ui'
import { timeAgo } from '../lib/format'
import { t } from '@shared/i18n'

export function RoleBadges({ p }: { p: PlayerInfo }) {
  const badges: ReactElement[] = []
  if (p.op) badges.push(<Badge key="op" tone="violet" title={t("Оператор, уровень {0}", p.opLevel ?? 4)}>OP{p.opLevel ? ` ${p.opLevel}` : ''}</Badge>)
  if (p.whitelisted) badges.push(<Badge key="wl" tone="blue" title={t("В белом списке")}>WL</Badge>)
  if (p.banned) badges.push(<Badge key="ban" tone="red" title={p.banReason ?? t("Забанен")}>BAN</Badge>)
  if (p.ipBanned) badges.push(<Badge key="ipban" tone="red" title={t("IP забанен")}>IP-BAN</Badge>)
  if (!badges.length) badges.push(<Badge key="pl" tone="gray">{t("Игрок")}</Badge>)
  return <div className="flex flex-wrap gap-1">{badges}</div>
}

export function roleLabel(p: PlayerInfo): string {
  if (p.op) return (p.opLevel ?? 4) >= 4 ? 'Admin' : 'Mod'
  return 'Player'
}

export function StatusCell({ p, now }: { p: PlayerInfo; now: number }) {
  if (p.online) {
    return (
      <div className="leading-tight">
        <div className={clsx('flex items-center gap-1.5 text-[12px] font-medium', p.afk ? 'text-[#facc15]' : 'text-[#4ade80]')}>
          <span className={clsx('size-1.5 rounded-full', p.afk ? 'bg-warn' : 'bg-brand')} />
          {p.afk ? 'AFK' : t("Онлайн")}
        </div>
        <div className="text-[11px] text-ink-3 tabular-nums">{p.loginAt ? formatDuration(now - p.loginAt) : '—'}</div>
      </div>
    )
  }
  return (
    <div className="leading-tight">
      <div className="text-[12px] text-ink-3">{t("Офлайн")}</div>
      <div className="text-[11px] text-ink-3">{timeAgo(p.lastSeen, now)}</div>
    </div>
  )
}

export function PingCell({ ping }: { ping: number | null }) {
  if (ping === null || ping === undefined) {
    return (
      <span className="text-ink-3" title={t("Сервер не сообщает пинг через консоль. Установите мод/плагин spark — BlockPilot будет читать пинг через «spark ping».")}>
        —
      </span>
    )
  }
  const tone = ping < 80 ? 'text-brand' : ping < 180 ? 'text-warn' : 'text-danger'
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums">
      <Signal className={clsx('size-3.5', tone)} />
      {ping}
    </span>
  )
}

export function GeoCell({ p }: { p: PlayerInfo }) {
  if (!p.ip) return <span className="text-ink-3">—</span>
  return (
    <div className="leading-tight">
      <div className="font-mono text-[11.5px] text-ink-2">{p.ip}</div>
      <div className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-3">
        {p.geo?.countryCode && <span className="rounded bg-white/8 px-1 font-semibold text-ink-2">{p.geo.countryCode}</span>}
        <span className="truncate">{p.geo ? [p.geo.country, p.geo.city].filter(Boolean).join(', ') : '…'}</span>
      </div>
    </div>
  )
}

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <div className="h-1 w-14 overflow-hidden rounded-full bg-white/8">
      <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(1, value / max)) * 100}%`, background: color }} />
    </div>
  )
}

export function VitalsCell({ p }: { p: PlayerInfo }) {
  if (!p.online || p.health === undefined) return <span className="text-ink-3">—</span>
  return (
    <div className="space-y-1 text-[11px] tabular-nums">
      <div className="flex items-center gap-1.5" title={t("Здоровье {0} / 20", p.health?.toFixed(1))}>
        <span className="w-3 text-[#f87171]">♥</span>
        <Bar value={p.health ?? 0} max={20} color="#ef4444" />
        <span className="text-ink-2">{Math.round(p.health ?? 0)}</span>
      </div>
      <div className="flex items-center gap-1.5" title={t("Голод {0} / 20", p.food)}>
        <span className="w-3 text-[#fb923c]">🍗</span>
        <Bar value={p.food ?? 0} max={20} color="#f59e0b" />
        <span className="text-ink-2">{p.food ?? '—'}</span>
      </div>
    </div>
  )
}

const DIM_COLOR: Record<string, string> = {
  'minecraft:overworld': 'text-[#4ade80]',
  'minecraft:the_nether': 'text-[#f87171]',
  'minecraft:the_end': 'text-[#c4b5fd]'
}

export function PosCell({ p }: { p: PlayerInfo }) {
  if (!p.pos) return <span className="text-ink-3">—</span>
  return (
    <div className="leading-tight">
      <div className="font-mono text-[11.5px] text-ink-2 tabular-nums">
        {Math.round(p.pos.x)} {Math.round(p.pos.y)} {Math.round(p.pos.z)}
      </div>
      <div className={clsx('text-[11px]', DIM_COLOR[p.pos.dimension] ?? 'text-ink-3')}>{dimensionLabel(p.pos.dimension)}</div>
    </div>
  )
}

export const GAMEMODE_LABEL: Record<string, string> = {
  survival: 'Survival',
  creative: 'Creative',
  adventure: 'Adventure',
  spectator: 'Spectator'
}
