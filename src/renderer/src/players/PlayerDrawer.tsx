// Slide-over with everything about one player: session, vitals, position, permissions, stats, actions, inventory.
import { useState } from 'react'
import {
  Backpack,
  Ban,
  Copy,
  Crown,
  Footprints,
  Gamepad2,
  Gavel,
  Gift,
  Hammer,
  HeartPulse,
  ListChecks,
  MapPin,
  MessageSquare,
  MicOff,
  Pickaxe,
  RefreshCw,
  Skull,
  Swords,
  Timer,
  Trash2,
  UserX,
  X
} from 'lucide-react'
import type { InventoryItem, PlayerInfo, PlayerInventory } from '@shared/types'
import { dimensionLabel, formatDuration } from '@shared/minecraft'
import { api } from '../api'
import { run, useApp } from '../store'
import { useNow } from '../lib/hooks'
import { compact, formatDateTime, formatTicks, timeAgo } from '../lib/format'
import { Avatar } from '../components/Avatar'
import { Badge, Button, Drawer, Spinner, Toggle } from '../components/ui'
import { doAction, usePlayerUi } from './PlayerActionDialog'
import { GAMEMODE_LABEL, PingCell, RoleBadges } from './PlayerParts'
import { InventoryView } from './InventoryView'
import { RollbackPanel } from './RollbackPanel'
import { copyText } from '../lib/storage'
import { t } from '@shared/i18n'

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-[12.5px]">
      <span className="text-ink-3">{label}</span>
      <span className="min-w-0 truncate text-right text-ink">{children}</span>
    </div>
  )
}

function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="border-t border-line-soft px-5 py-4">
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{title}</h4>
        {actions}
      </div>
      {children}
    </section>
  )
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line-soft bg-card px-3 py-2">
      <div className="flex items-center gap-1.5 text-[11px] text-ink-3">
        {icon}
        {label}
      </div>
      <div className="mt-0.5 text-[15px] font-semibold tabular-nums">{value}</div>
    </div>
  )
}

function Meter({ label, value, max, color }: { label: string; value?: number; max: number; color: string }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-[11.5px]">
        <span className="text-ink-3">{label}</span>
        <span className="tabular-nums">{value !== undefined ? `${Math.round(value * 10) / 10} / ${max}` : '—'}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full" style={{ background: `${color}2a` }}>
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${((value ?? 0) / max) * 100}%`, background: color }} />
      </div>
    </div>
  )
}

export function PlayerDrawer({ serverId }: { serverId: string }) {
  const name = usePlayerUi((s) => s.drawer)
  const open = usePlayerUi((s) => s.openDrawer)
  const player = useApp((s) => s.players[serverId]?.find((p) => p.name === name))
  if (!name) return null
  return (
    <Drawer open onClose={() => open(null)} width={540}>
      {player ? <DrawerBody serverId={serverId} p={player} onClose={() => open(null)} /> : <div className="p-6 text-ink-3">{t("Игрок не найден")}</div>}
    </Drawer>
  )
}

function DrawerBody({ serverId, p, onClose }: { serverId: string; p: PlayerInfo; onClose: () => void }) {
  const now = useNow(1000)
  const openAction = usePlayerUi((s) => s.openAction)
  const toast = useApp((s) => s.toast)
  const confirm = useApp((s) => s.confirm)
  const running = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.state.status === 'online')
  const [inv, setInv] = useState<PlayerInventory | null>(null)
  const [invLoading, setInvLoading] = useState(false)

  const loadInventory = async () => {
    setInvLoading(true)
    const r = await run(() => api.players.inventory(serverId, p.name))
    setInvLoading(false)
    if (r) setInv(r)
  }
  const act = (a: Parameters<typeof doAction>[1], msg: string) => doAction(serverId, a, msg)
  const st = p.stats

  return (
    <>
      <header className="relative flex items-center gap-4 px-5 pt-5 pb-4">
        <Avatar name={p.name} uuid={p.uuid} size={56} className="shadow-lg shadow-black/40" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[18px] font-bold">{p.name}</h2>
            {p.online ? <Badge tone={p.afk ? 'yellow' : 'green'}>{p.afk ? 'AFK' : 'Online'}</Badge> : <Badge>Offline</Badge>}
          </div>
          <button
            className="mt-0.5 flex items-center gap-1 font-mono text-[11px] text-ink-3 hover:text-ink-2"
            onClick={() => {
              if (!p.uuid) return
              copyText(p.uuid)
              toast('success', t("UUID скопирован"))
            }}
          >
            {p.uuid ?? t("UUID неизвестен")} {p.uuid && <Copy className="size-3" />}
          </button>
          <div className="mt-1.5">
            <RoleBadges p={p} />
          </div>
        </div>
        <button onClick={onClose} className="absolute top-4 right-4 rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink">
          <X className="size-4" />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section title={t("Сессия и подключение")}>
          <Row label={t("Статус")}>{p.online ? (p.afk ? t("AFK (нет движения)") : t("В игре")) : t("Был(а) {0}", timeAgo(p.lastSeen, now))}</Row>
          <Row label={t("Время входа")}>{p.online && p.loginAt ? formatDateTime(p.loginAt) : '—'}</Row>
          <Row label={t("Длительность сессии")}>{p.online && p.loginAt ? formatDuration(now - p.loginAt) : '—'}</Row>
          <Row label={t("IP-адрес")}>
            {p.ip ? (
              <button
                className="font-mono hover:text-brand"
                onClick={() => {
                  copyText(p.ip!)
                  toast('success', t("IP скопирован"))
                }}
              >
                {p.ip}
              </button>
            ) : (
              '—'
            )}
          </Row>
          <Row label={t("Страна / город")}>
            {p.geo ? (
              <>
                {p.geo.countryCode && <span className="mr-1 rounded bg-fg/8 px-1 text-[11px] font-semibold">{p.geo.countryCode}</span>}
                {[p.geo.country, p.geo.city].filter(Boolean).join(', ')}
              </>
            ) : (
              '—'
            )}
          </Row>
          {p.geo?.isp && <Row label={t("Провайдер")}>{p.geo.isp}</Row>}
          <Row label={t("Клиент")}>{p.client ?? '—'}</Row>
          <Row label={t("Пинг")}>
            <PingCell ping={p.ping} />
          </Row>
          <Row label={t("Первый вход")}>{p.firstSeen ? formatDateTime(p.firstSeen) : '—'}</Row>
        </Section>

        <Section title={t("Состояние")}>
          <div className="grid grid-cols-2 gap-3">
            <Meter label={t("Здоровье (HP)")} value={p.online ? p.health : undefined} max={20} color="#ef4444" />
            <Meter label={t("Голод")} value={p.online ? p.food : undefined} max={20} color="#f59e0b" />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Stat icon={<Crown className="size-3.5" />} label={t("Уровень XP")} value={p.online && p.xpLevel !== undefined ? String(p.xpLevel) : '—'} />
            <Stat icon={<Gamepad2 className="size-3.5" />} label={t("Режим")} value={p.gamemode ? GAMEMODE_LABEL[p.gamemode] : '—'} />
            <Stat icon={<MapPin className="size-3.5" />} label={t("Измерение")} value={p.pos ? dimensionLabel(p.pos.dimension) : '—'} />
          </div>
          {p.pos && (
            <div className="mt-2 flex items-center justify-between rounded-lg border border-line-soft bg-card px-3 py-2 font-mono text-[12px]">
              <span>
                X {p.pos.x.toFixed(1)} · Y {p.pos.y.toFixed(1)} · Z {p.pos.z.toFixed(1)}
              </span>
              <button
                className="text-ink-3 hover:text-ink"
                title={t("Скопировать координаты")}
                onClick={() => {
                  copyText(`${Math.round(p.pos!.x)} ${Math.round(p.pos!.y)} ${Math.round(p.pos!.z)}`)
                  toast('success', t("Координаты скопированы"))
                }}
              >
                <Copy className="size-3.5" />
              </button>
            </div>
          )}
          {!running && <p className="mt-2 text-[11px] text-ink-3">{t("Живые данные (HP, позиция, режим) обновляются через RCON, когда сервер запущен.")}</p>}
        </Section>

        <Section title={t("Права и доступ")}>
          <div className="flex items-center justify-between py-1.5 text-[12.5px]">
            <span>{t("Оператор (OP)")}</span>
            <Toggle checked={p.op} disabled={!running} onChange={(v) => void act({ type: v ? 'op' : 'deop', player: p.name }, v ? t("{0} теперь оператор", p.name) : t("{0} больше не оператор", p.name))} />
          </div>
          <div className="flex items-center justify-between py-1.5 text-[12.5px]">
            <span>{t("В белом списке")}</span>
            <Toggle
              checked={p.whitelisted}
              disabled={!running}
              onChange={(v) => void act({ type: v ? 'whitelist-add' : 'whitelist-remove', player: p.name }, v ? t("Добавлен в whitelist") : t("Удалён из whitelist"))}
            />
          </div>
          {(p.banned || p.ipBanned) && (
            <div className="mt-2 flex items-center justify-between rounded-lg border border-danger/25 bg-danger/8 px-3 py-2 text-[12px]">
              <span className="text-danger-ink">
                {p.banned ? t("Забанен{0}", p.banReason ? `: ${p.banReason}` : '') : t("IP забанен")}
              </span>
              <div className="flex gap-1.5">
                {p.banned && (
                  <Button size="sm" disabled={!running} onClick={() => void act({ type: 'pardon', player: p.name }, t("Бан снят"))}>
                    {t("Разбанить")}
                  </Button>
                )}
                {p.ipBanned && p.ip && (
                  <Button size="sm" disabled={!running} onClick={() => void act({ type: 'pardon-ip', ip: p.ip! }, t("IP-бан снят"))}>
                    {t("Снять IP-бан")}
                  </Button>
                )}
              </div>
            </div>
          )}
        </Section>

        <Section title={t("Статистика (world/stats)")}>
          {st ? (
            <div className="grid grid-cols-3 gap-2">
              <Stat icon={<Timer className="size-3.5" />} label={t("Наиграно")} value={formatTicks(st.playTimeTicks)} />
              <Stat icon={<Skull className="size-3.5" />} label={t("Смертей")} value={compact(st.deaths)} />
              <Stat icon={<Swords className="size-3.5" />} label={t("Убито мобов")} value={compact(st.mobKills)} />
              <Stat icon={<Swords className="size-3.5" />} label={t("Убито игроков")} value={compact(st.playerKills)} />
              <Stat icon={<Pickaxe className="size-3.5" />} label={t("Добыто блоков")} value={compact(st.blocksMined)} />
              <Stat icon={<Footprints className="size-3.5" />} label={t("Пройдено")} value={t("{0} км", (st.distanceCm / 100_000).toFixed(1))} />
              <Stat icon={<ListChecks className="size-3.5" />} label={t("Прыжков")} value={compact(st.jumps)} />
              <Stat icon={<Hammer className="size-3.5" />} label={t("Скрафчено")} value={compact(st.itemsCrafted)} />
              <Stat icon={<HeartPulse className="size-3.5" />} label={t("Урон получен")} value={compact(st.damageTaken / 10)} />
            </div>
          ) : (
            <p className="text-[12px] text-ink-3">{t("Файл статистики не найден (появится после первого сохранения мира).")}</p>
          )}
        </Section>

        <Section title={t("Быстрые действия")}>
          <div className="grid grid-cols-3 gap-2">
            <Button disabled={!p.online} icon={<UserX className="size-3.5" />} onClick={() => openAction('kick', p)}>
              Kick
            </Button>
            <Button variant="danger" disabled={!running} icon={<Gavel className="size-3.5" />} onClick={() => openAction('ban', p)}>
              Ban
            </Button>
            <Button variant="danger" disabled={!running} icon={<Ban className="size-3.5" />} onClick={() => openAction('ban-ip', p)}>
              Ban IP
            </Button>
            <Button disabled={!running} icon={<MicOff className="size-3.5" />} onClick={() => openAction('mute', p)}>
              Mute
            </Button>
            <Button disabled={!p.online} icon={<MapPin className="size-3.5" />} onClick={() => openAction('tp', p)}>
              Teleport
            </Button>
            <Button disabled={!p.online} icon={<Gift className="size-3.5" />} onClick={() => openAction('give', p)}>
              Give Item
            </Button>
            <Button disabled={!p.online} icon={<Gamepad2 className="size-3.5" />} onClick={() => openAction('gamemode', p)}>
              {t("Режим")}
            </Button>
            <Button disabled={!p.online} icon={<MessageSquare className="size-3.5" />} onClick={() => openAction('message', p)}>
              {t("Сообщение")}
            </Button>
            <Button disabled={!p.online} icon={<HeartPulse className="size-3.5" />} onClick={() => void act({ type: 'heal', player: p.name }, t("{0} вылечен", p.name))}>
              Heal
            </Button>
            <Button
              variant="warn"
              disabled={!p.online}
              icon={<Skull className="size-3.5" />}
              onClick={async () => {
                if ((await confirm({ title: t("Убить игрока?"), message: `/kill ${p.name}`, danger: true, confirmLabel: 'Kill' })).ok)
                  void act({ type: 'kill', player: p.name }, t("{0} убит", p.name))
              }}
            >
              Kill
            </Button>
            <Button
              variant="warn"
              disabled={!p.online}
              icon={<Trash2 className="size-3.5" />}
              onClick={async () => {
                if ((await confirm({ title: t("Очистить инвентарь?"), message: t("Весь инвентарь {0} будет удалён без возможности отмены.", p.name), danger: true, confirmLabel: t("Очистить") })).ok)
                  void act({ type: 'clear', player: p.name }, t("Инвентарь очищен")).then(() => inv && loadInventory())
              }}
            >
              Clear Inv
            </Button>
          </div>
        </Section>

        <Section
          title={t("Инвентарь / NBT")}
          actions={
            <Button size="sm" icon={invLoading ? <Spinner className="size-3.5" /> : inv ? <RefreshCw className="size-3.5" /> : <Backpack className="size-3.5" />} onClick={() => void loadInventory()} disabled={invLoading}>
              {inv ? t("Обновить") : t("Загрузить")}
            </Button>
          }
        >
          {inv ? (
            inv.found ? (
              <>
                <InventoryView
                  serverId={serverId}
                  inv={inv}
                  onGiveCopy={(item: InventoryItem) => void act({ type: 'give', player: p.name, item: item.id, count: item.count }, t("Выдано: {0} ×{1}", item.id, item.count))}
                  onClearItem={(item: InventoryItem) =>
                    void act({ type: 'clear', player: p.name, item: item.id }, t("Забрано: {0}", item.id)).then(() => loadInventory())
                  }
                />
                {inv.savedAt && <p className="mt-2 text-[11px] text-ink-3">{t("Снимок playerdata от")} {formatDateTime(inv.savedAt)}</p>}
              </>
            ) : (
              <p className="text-[12px] text-ink-3">{inv.message}</p>
            )
          ) : (
            <p className="text-[12px] text-ink-3">{t("Загружается из playerdata/<uuid>.dat (для онлайн-игрока перед чтением выполняется save-all).")}</p>
          )}
        </Section>

        <Section title={t("Откат из бэкапа")}>
          <RollbackPanel serverId={serverId} player={p.name} />
        </Section>
      </div>
    </>
  )
}
