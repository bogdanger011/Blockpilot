import { useMemo, useState } from 'react'
import { BarChart3, Gavel, MapPin, RefreshCw, Search, UserX, Users } from 'lucide-react'
import { PlayerStatsDialog } from '../players/PlayerStatsDialog'
import type { PlayerInfo } from '@shared/types'
import { useApp } from '../store'
import { useNow } from '../lib/hooks'
import { shortUuid } from '../lib/format'
import { Avatar } from '../components/Avatar'
import { Button, Card, EmptyState, IconButton, Segmented } from '../components/ui'
import { usePlayerUi } from '../players/PlayerActionDialog'
import { GAMEMODE_LABEL, GeoCell, PingCell, PosCell, RoleBadges, StatusCell, VitalsCell } from '../players/PlayerParts'
import { t } from '@shared/i18n'

type Filter = 'online' | 'all' | 'op' | 'whitelist' | 'banned'

export function PlayersTab({ serverId }: { serverId: string }) {
  const [stats, setStats] = useState(false)
  const players = useApp((s) => s.players[serverId])
  const refresh = useApp((s) => s.refreshPlayers)
  const now = useNow(1000)
  const [filter, setFilter] = useState<Filter>('online')
  const [q, setQ] = useState('')
  const openDrawer = usePlayerUi((s) => s.openDrawer)
  const openAction = usePlayerUi((s) => s.openAction)
  const all = players ?? []

  const counts = useMemo(
    () => ({
      online: all.filter((p) => p.online).length,
      all: all.length,
      op: all.filter((p) => p.op).length,
      whitelist: all.filter((p) => p.whitelisted).length,
      banned: all.filter((p) => p.banned || p.ipBanned).length
    }),
    [all]
  )

  const list = useMemo(() => {
    const query = q.trim().toLowerCase()
    return all.filter((p: PlayerInfo) => {
      if (filter === 'online' && !p.online) return false
      if (filter === 'op' && !p.op) return false
      if (filter === 'whitelist' && !p.whitelisted) return false
      if (filter === 'banned' && !p.banned && !p.ipBanned) return false
      if (!query) return true
      return p.name.toLowerCase().includes(query) || p.uuid?.includes(query) || p.ip?.includes(query) || p.geo?.country?.toLowerCase().includes(query)
    })
  }, [all, filter, q])

  return (
    <Card
      className="h-full"
      icon={<Users className="size-4" />}
      title={t("Игроки")}
      subtitle={t("Консоль, RCON, usercache / ops / whitelist / bans, world/stats и playerdata")}
      actions={
        <>
          <Button size="sm" icon={<BarChart3 className="size-3.5" />} onClick={() => setStats(true)}>
            {t("Статистика")}
          </Button>
          {stats && <PlayerStatsDialog serverId={serverId} onClose={() => setStats(false)} />}
          <div className="relative w-56">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-3" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("Ник, UUID, IP, страна…")}
              className="h-8 w-full rounded-lg border border-line bg-input pr-2 pl-8 text-[12.5px] focus:border-brand/60 focus:outline-none"
            />
          </div>
          <Segmented<Filter>
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'online', label: t("Онлайн"), count: counts.online },
              { value: 'all', label: t("Все"), count: counts.all },
              { value: 'op', label: 'OP', count: counts.op },
              { value: 'whitelist', label: 'Whitelist', count: counts.whitelist },
              { value: 'banned', label: t("Баны"), count: counts.banned }
            ]}
          />
          <IconButton title={t("Обновить")} onClick={() => void refresh(serverId)}>
            <RefreshCw className="size-4" />
          </IconButton>
        </>
      }
    >
      {list.length === 0 ? (
        <EmptyState
          icon={<Users className="size-5" />}
          title={filter === 'online' ? t("Сейчас никого нет онлайн") : t("Игроки не найдены")}
          text={filter === 'online' ? t("Переключитесь на «Все», чтобы увидеть всех, кто когда-либо заходил на сервер.") : undefined}
          action={filter === 'online' && counts.all > 0 ? <Button onClick={() => setFilter('all')}>{t("Показать всех (")}{counts.all})</Button> : undefined}
        />
      ) : (
        <div className="h-full overflow-auto">
          <table className="w-full min-w-[980px] border-separate border-spacing-0 text-left text-[12.5px]">
            <thead className="sticky top-0 z-10 bg-raised text-[11px] tracking-wide text-ink-3 uppercase">
              <tr>
                {[t("Игрок"), t("Статус"), t("IP / Гео"), t("Пинг"), t("Режим"), t("HP / Еда"), 'XP', t("Координаты"), t("Роль"), ''].map((h, i) => (
                  <th key={i} className="border-b border-line px-3 py-2 font-semibold first:pl-4 last:sticky last:right-0 last:bg-raised">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.name} className="group cursor-pointer transition-colors hover:bg-fg/[0.03]" onClick={() => openDrawer(p.name)}>
                  <td className="border-b border-line-soft px-3 py-2 pl-4">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={p.name} uuid={p.uuid} size={28} />
                      <div className="min-w-0 leading-tight">
                        <div className="font-semibold">{p.name}</div>
                        <div className="text-[10.5px] whitespace-nowrap text-ink-3">
                          {p.client ?? 'Java'} · <span className="font-mono">{shortUuid(p.uuid)}</span>
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="border-b border-line-soft px-3 py-2">
                    <StatusCell p={p} now={now} />
                  </td>
                  <td className="border-b border-line-soft px-3 py-2">
                    <GeoCell p={p} />
                  </td>
                  <td className="border-b border-line-soft px-3 py-2">
                    <PingCell ping={p.ping} />
                  </td>
                  <td className="border-b border-line-soft px-3 py-2 text-ink-2">{p.online && p.gamemode ? GAMEMODE_LABEL[p.gamemode] : '—'}</td>
                  <td className="border-b border-line-soft px-3 py-2">
                    <VitalsCell p={p} />
                  </td>
                  <td className="border-b border-line-soft px-3 py-2 tabular-nums">{p.online && p.xpLevel !== undefined ? p.xpLevel : '—'}</td>
                  <td className="border-b border-line-soft px-3 py-2">
                    <PosCell p={p} />
                  </td>
                  <td className="border-b border-line-soft px-3 py-2">
                    <RoleBadges p={p} />
                  </td>
                  <td className="sticky right-0 border-b border-line-soft bg-panel px-3 py-2" onClick={(e) => e.stopPropagation()}>
                    <div className="flex justify-end gap-1.5">
                      {p.online && (
                        <>
                          <Button size="sm" icon={<UserX className="size-3.5" />} onClick={() => openAction('kick', p)}>
                            Kick
                          </Button>
                          <IconButton title={t("Телепорт")} className="size-7" onClick={() => openAction('tp', p)}>
                            <MapPin className="size-3.5" />
                          </IconButton>
                        </>
                      )}
                      {!p.banned && (
                        <IconButton title={t("Забанить")} className="size-7 border-danger/25 bg-danger/10 text-danger-ink hover:bg-danger/20" onClick={() => openAction('ban', p)}>
                          <Gavel className="size-3.5" />
                        </IconButton>
                      )}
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
