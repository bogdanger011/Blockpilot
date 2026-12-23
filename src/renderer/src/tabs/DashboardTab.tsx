// Overview: players panel, mods panel, quick console and live performance (layout of the reference mockup).
import { supportsAddons } from '@shared/minecraft'
import { useMemo, useState } from 'react'
import { Activity, BarChart3, Cpu, Gavel, MemoryStick, MoreVertical, Puzzle, RefreshCw, SquareTerminal, UserX, Users, Gauge, Boxes, Map as MapIcon } from 'lucide-react'
import type { StatsSample } from '@shared/types'
import { useApp } from '../store'
import { Avatar } from '../components/Avatar'
import { Sparkline } from '../components/Sparkline'
import { Button, Card, EmptyState, IconButton, Toggle } from '../components/ui'
import { ConsoleView } from '../components/ConsoleView'
import { usePlayerUi } from '../players/PlayerActionDialog'
import { PingCell, roleLabel } from '../players/PlayerParts'
import { checkAndUpdateAll, DropHint, ModIcon, toggleMod, useMods } from './ModsTab'
import { ModrinthDialog } from './ModrinthDialog'
import { api } from '../api'
import { run } from '../store'
import { t } from '@shared/i18n'
import { PlayerPackStrip } from './PlayerPackStrip'

function PlayersPanel({ serverId, className }: { serverId: string; className?: string }) {
  const players = useApp((s) => s.players[serverId])
  const refresh = useApp((s) => s.refreshPlayers)
  const setTab = useApp((s) => s.setTab)
  const openDrawer = usePlayerUi((s) => s.openDrawer)
  const openAction = usePlayerUi((s) => s.openAction)
  const online = (players ?? []).filter((p) => p.online)
  return (
    <Card
      className={className}
      icon={<Users className="size-4" />}
      title={t("Игроки онлайн")}
      subtitle={t("Админ-панель · {0} в игре", online.length)}
      actions={
        <>
          <IconButton title={t("Обновить")} onClick={() => void refresh(serverId)}>
            <RefreshCw className="size-4" />
          </IconButton>
          <Button icon={<Users className="size-4" />} onClick={() => setTab('players')}>
            {t("Все игроки")}
          </Button>
        </>
      }
    >
      {online.length === 0 ? (
        <EmptyState icon={<Users className="size-5" />} title={t("Никого нет онлайн")} text={t("Игроки появятся здесь сразу после входа на сервер.")} />
      ) : (
        <div className="h-full overflow-auto px-3 pb-2">
          <table className="w-full border-separate border-spacing-0 text-left text-[12.5px]">
            <thead className="sticky top-0 z-10 bg-panel text-[11.5px] text-ink-3">
              <tr>
                <th className="py-2 pl-2 font-medium">{t("Ник")}</th>
                <th className="py-2 font-medium">{t("Пинг")}</th>
                <th className="py-2 font-medium">{t("Роль")}</th>
                <th className="py-2 pr-2 text-right font-medium">{t("Действия")}</th>
              </tr>
            </thead>
            <tbody>
              {online.map((p) => (
                <tr key={p.name} className="group cursor-pointer hover:bg-fg/[0.03]" onClick={() => openDrawer(p.name)}>
                  <td className="border-t border-line-soft py-1.5 pl-2">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={p.name} uuid={p.uuid} size={22} />
                      <span className="font-medium">{p.name}</span>
                      {p.afk && <span className="text-[10.5px] font-semibold text-warn">AFK</span>}
                    </div>
                  </td>
                  <td className="border-t border-line-soft py-1.5">
                    <PingCell ping={p.ping} />
                  </td>
                  <td className="border-t border-line-soft py-1.5 text-ink-2">{roleLabel(p)}</td>
                  <td className="border-t border-line-soft py-1.5 pr-2" onClick={(e) => e.stopPropagation()}>
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" title="Quick Kick" icon={<UserX className="size-3.5" />} onClick={() => openAction('kick', p)}>
                        <span className="max-[1260px]:hidden">Quick Kick</span>
                      </Button>
                      <Button size="sm" variant="danger" icon={<Gavel className="size-3.5" />} onClick={() => openAction('ban', p)}>
                        Ban
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function ModsPanel({ serverId }: { serverId: string }) {
  const { mods, setMods, reload } = useMods(serverId)
  const running = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.state.status !== 'offline')
  const setTab = useApp((s) => s.setTab)
  const [updating, setUpdating] = useState(false)
  const [modrinth, setModrinth] = useState(false)
  const active = (mods ?? []).filter((m) => m.enabled).length
  return (
    <Card
      icon={<Puzzle className="size-4" />}
      title={t("Моды и плагины")}
      subtitle={mods ? t("{0} активных из {1}", active, mods.length) : t("Загрузка…")}
      actions={
        <>
          <IconButton title={t("Обновить список")} onClick={() => void reload()}>
            <RefreshCw className="size-4" />
          </IconButton>
          <Button
            variant="primary"
            loading={updating}
            icon={<RefreshCw className="size-4" />}
            onClick={async () => {
              setUpdating(true)
              await checkAndUpdateAll(serverId, setMods)
              setUpdating(false)
            }}
          >
            Update All
          </Button>
        </>
      }
    >
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1 overflow-auto px-3">
          <table className="w-full border-separate border-spacing-0 text-left text-[12.5px]">
            <thead className="sticky top-0 z-10 bg-panel text-[11.5px] text-ink-3">
              <tr>
                <th className="py-2 pl-2 font-medium">{t("Мод")}</th>
                <th className="py-2 font-medium">{t("Версия")}</th>
                <th className="py-2 font-medium">{t("Включён")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(mods ?? []).map((m) => (
                <tr key={`${m.folder}/${m.fileName}`} className="hover:bg-fg/[0.03]">
                  <td className="border-t border-line-soft py-1.5 pl-2">
                    <div className="flex items-center gap-2.5">
                      <ModIcon mod={m} size={22} />
                      <span className={m.enabled ? 'font-medium' : 'text-ink-3'}>{m.name}</span>
                    </div>
                  </td>
                  <td className="border-t border-line-soft py-1.5 font-mono text-[11.5px] text-ink-2">{m.version ?? '—'}</td>
                  <td className="border-t border-line-soft py-1.5">
                    <Toggle checked={m.enabled} onChange={(v) => void toggleMod(serverId, m, v, running)} />
                  </td>
                  <td className="border-t border-line-soft py-1.5 text-right">
                    <button className="rounded p-1 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Подробнее")} onClick={() => setTab('mods')}>
                      <MoreVertical className="size-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {mods && mods.length === 0 && <div className="py-6 text-center text-[12px] text-ink-3">{t("Модов и плагинов пока нет")}</div>}
        </div>
        <DropHint
          onBrowse={async () => {
            const p = await api.app.selectFile(t("Выберите .jar"), undefined, ['jar'])
            if (p) {
              await run(() => api.mods.install(serverId, [p]), t("Мод установлен"))
              void reload()
            }
          }}
          onModrinth={() => setModrinth(true)}
        />
      </div>
      {modrinth && <ModrinthDialog serverId={serverId} onClose={() => setModrinth(false)} onInstalled={() => void reload()} />}
    </Card>
  )
}

function StatTile({
  icon,
  label,
  value,
  sub,
  values,
  max,
  min,
  color,
  format,
  times
}: {
  icon: React.ReactNode
  label: string
  value: string
  sub?: string
  values: (number | null)[]
  max: number
  min?: number
  color: string
  format: (v: number) => string
  times: number[]
}) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-line-soft bg-card p-3">
      <div className="flex items-center justify-between text-[11.5px] text-ink-3">
        <span>{label}</span>
        <span style={{ color }}>{icon}</span>
      </div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="shrink-0 whitespace-nowrap text-[19px] font-semibold tabular-nums">{value}</span>
        {sub && <span className="truncate text-[11px] text-ink-3">{sub}</span>}
      </div>
      <div className="mt-auto pt-2">
        {values.length > 1 ? (
          <Sparkline values={values} max={max} min={min} color={color} format={format} times={times} height={58} />
        ) : (
          <div className="flex h-[58px] items-center text-[11px] text-ink-3">{t("нет данных")}</div>
        )}
      </div>
    </div>
  )
}

export function PerformancePanel({ serverId }: { serverId: string }) {
  const stats = useApp((s) => s.stats[serverId])
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  const history: StatsSample[] = useMemo(() => (stats?.history ?? []).slice(-60), [stats])
  const cur = history.at(-1)
  const running = server && server.state.status !== 'offline' && server.state.status !== 'crashed'
  const memMax = stats?.memMaxMB ?? (server?.config.memoryMaxGB ?? 1) * 1024
  const times = history.map((h) => h.t)
  const tps = cur?.tps
  const tpsTone = tps == null ? '' : tps >= 19 ? t("Стабильно") : tps >= 15 ? t("Нагрузка") : t("Лаги")

  return (
    <Card
      icon={<BarChart3 className="size-4" />}
      title={t("Производительность")}
      subtitle={running ? (server?.state.rconConnected ? t("CPU/RAM процесса · TPS через RCON") : t("CPU/RAM процесса · TPS ждёт RCON")) : t("Сервер остановлен")}
      bodyClassName="overflow-y-auto"
    >
      <div className="grid h-full grid-cols-3 gap-3 p-3">
        <StatTile
          icon={<Cpu className="size-4" />}
          label="CPU"
          value={running && cur ? `${cur.cpu.toFixed(0)}%` : '—'}
          values={history.map((h) => h.cpu)}
          max={100}
          color="var(--color-series-cpu)"
          format={(v) => `${v.toFixed(1)}%`}
          times={times}
        />
        <StatTile
          icon={<MemoryStick className="size-4" />}
          label="RAM"
          value={running && cur ? `${(cur.memMB / 1024).toFixed(1)} GB` : '—'}
          sub={`/ ${(memMax / 1024).toFixed(0)} GB`}
          values={history.map((h) => h.memMB)}
          max={Math.max(memMax * 1.15, ...history.map((h) => h.memMB))}
          color="var(--color-series-ram)"
          format={(v) => `${(v / 1024).toFixed(2)} GB`}
          times={times}
        />
        <StatTile
          icon={<Activity className="size-4" />}
          label="TPS"
          value={running && tps != null ? tps.toFixed(1) : '—'}
          sub={running && tps != null ? tpsTone : undefined}
          values={history.map((h) => h.tps)}
          max={20}
          min={0}
          color="var(--color-series-tps)"
          format={(v) => `${v.toFixed(1)} TPS`}
          times={times}
        />
        <div className="col-span-3 grid grid-cols-3 gap-3 text-[12px]">
          {[
            { icon: <Gauge className="size-3.5" />, label: 'MSPT', value: running && cur?.mspt != null ? t("{0} мс", cur.mspt.toFixed(1)) : '—' },
            { icon: <Boxes className="size-3.5" />, label: t("Сущности"), value: running && cur?.entities != null ? String(cur.entities) : '—' },
            { icon: <MapIcon className="size-3.5" />, label: t("Чанки"), value: running && cur?.chunks != null ? String(cur.chunks) : '—' }
          ].map((x) => (
            <div key={x.label} className="flex items-center justify-between rounded-lg border border-line-soft bg-card px-3 py-2">
              <span className="flex items-center gap-1.5 text-ink-3">
                {x.icon}
                {x.label}
              </span>
              <span className="font-semibold tabular-nums">{x.value}</span>
            </div>
          ))}
        </div>
        <HostRow />
      </div>
    </Card>
  )
}

/** Resource protection: the computer's CPU, memory and disks, and active warnings — one compact row. */
function HostRow() {
  const p = useApp((s) => s.protection)
  if (!p?.host) return null
  const h = p.host
  const usedGB = (h.memTotalMB - h.memAvailableMB) / 1024
  const minDisk = h.disks.reduce<(typeof h.disks)[number] | null>((m, d) => (!m || d.freeGB < m.freeGB ? d : m), null)
  const dot = !p.enabled ? 'bg-ink-3' : p.level === 'critical' ? 'bg-danger' : p.level === 'warning' ? 'bg-warn' : 'bg-brand'
  return (
    <div className="col-span-3 rounded-lg border border-line-soft bg-card px-3 py-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="flex items-center gap-1.5 text-ink-2" title={p.enabled ? t("Защита ресурсов включена") : t("Защита ресурсов выключена (Настройки)")}>
          <span className={`size-2 rounded-full ${dot}`} />
          {t("Компьютер")}
        </span>
        <span className="text-ink-3">
          CPU <b className="tabular-nums text-ink">{h.cpu === null ? '—' : `${Math.round(h.cpu)}%`}</b>
        </span>
        <span className="text-ink-3">
          RAM <b className="tabular-nums text-ink">{usedGB.toFixed(1)}</b> / {(h.memTotalMB / 1024).toFixed(0)} GB
        </span>
        {minDisk && (
          <span className="text-ink-3" title={h.disks.map((d) => `${d.label}: ${d.freeGB.toFixed(1)} GB`).join('\n')}>
            {t("Диск")} <b className="tabular-nums text-ink">{minDisk.freeGB.toFixed(0)} GB</b> {t("свободно")}
          </span>
        )}
      </div>
      {p.alerts.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-1">
          {p.alerts.slice(0, 3).map((a) => (
            <li key={a.key} className={a.level === 'critical' ? 'text-danger-ink' : 'text-warn-ink'} title={a.detail}>
              {a.level === 'critical' ? '⛔' : '⚠️'} {a.title}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function DashboardTab({ serverId }: { serverId: string }) {
  const setTab = useApp((s) => s.setTab)
  const type = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.config.type)
  const addons = !type || supportsAddons(type)
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto">
      <PlayerPackStrip serverId={serverId} />
      <div className="grid min-h-[560px] flex-1 grid-cols-2 grid-rows-[minmax(0,1.25fr)_minmax(0,1fr)] gap-4">
      <PlayersPanel serverId={serverId} className={addons ? undefined : 'col-span-2'} />
      {addons && <ModsPanel serverId={serverId} />}
      <Card
        icon={<SquareTerminal className="size-4" />}
        title={t("Быстрая консоль")}
        subtitle={t("Последние строки лога")}
        actions={
          <Button size="sm" onClick={() => setTab('console')}>
            {t("Открыть консоль")}
          </Button>
        }
        bodyClassName="overflow-hidden rounded-b-xl"
      >
        <ConsoleView serverId={serverId} compact maxLines={200} />
      </Card>
      <PerformancePanel serverId={serverId} />
      </div>
    </div>
  )
}
