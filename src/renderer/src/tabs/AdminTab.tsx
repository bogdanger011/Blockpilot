// Admin panel: world controls, game rules, whitelist, operators and ban lists.
import { useEffect, useRef, useState } from 'react'
import { CloudLightning, CloudRain, Crown, Gavel, Globe2, ListChecks, ImagePlus, Megaphone, Moon, Pickaxe, Plus, Skull, Trash2, RefreshCw, Save, ShieldCheck, Sun, Sunrise, Sunset, UserMinus, Wand2, X } from 'lucide-react'
import type { AdminLists, GameruleValue } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Avatar } from '../components/Avatar'
import { Badge, Button, Card, IconButton, Input, Select, Toggle } from '../components/ui'
import { doAction } from '../players/PlayerActionDialog'
import { formatDateTime } from '../lib/format'
import { t } from '@shared/i18n'

/**
 * Each rule under every name it had: up to 1.21.10 camelCase, 26.x renamed them (some entirely).
 * `fire` is a number in 26.x (spread radius around players): 0 = off; turning it on restores 128.
 * `number.exact`: on only at exactly that value (sleeping 0 % = one sleeper is enough; off = the default 100 %).
 * `property`: before the rule existed it was a server.properties line (PvP up to 1.21.8), applied on restart.
 */
type Rule = { id: string; names: string[]; label: string; number?: { on: string; off?: string; exact?: boolean }; property?: string }
const RULES: Rule[] = [
  { id: 'playersSleepingPercentage', names: ['playersSleepingPercentage', 'players_sleeping_percentage'], label: t("Ночь пропускает один спящий"), number: { on: '0', off: '100', exact: true } },
  { id: 'pvp', names: ['pvp'], label: t("PvP: игроки могут бить друг друга"), property: 'pvp' },
  { id: 'fallDamage', names: ['fallDamage', 'fall_damage'], label: t("Урон от падения") },
  { id: 'keepInventory', names: ['keepInventory', 'keep_inventory'], label: t("Сохранять инвентарь после смерти") },
  { id: 'doDaylightCycle', names: ['doDaylightCycle', 'advance_time'], label: t("Смена дня и ночи") },
  { id: 'doWeatherCycle', names: ['doWeatherCycle', 'advance_weather'], label: t("Смена погоды") },
  { id: 'mobGriefing', names: ['mobGriefing', 'mob_griefing'], label: t("Мобы ломают блоки (крипер, эндермен)") },
  { id: 'doFireTick', names: ['doFireTick', 'fire_spread_radius_around_player'], label: t("Распространение огня"), number: { on: '128' } },
  { id: 'doMobSpawning', names: ['doMobSpawning', 'spawn_mobs'], label: t("Спавн мобов") },
  { id: 'doInsomnia', names: ['doInsomnia', 'spawn_phantoms'], label: t("Фантомы") },
  { id: 'doImmediateRespawn', names: ['doImmediateRespawn', 'immediate_respawn'], label: t("Мгновенное возрождение") },
  { id: 'naturalRegeneration', names: ['naturalRegeneration', 'natural_health_regeneration'], label: t("Естественная регенерация") },
  { id: 'announceAdvancements', names: ['announceAdvancements', 'show_advancement_messages'], label: t("Объявлять достижения") },
  { id: 'showDeathMessages', names: ['showDeathMessages', 'show_death_messages'], label: t("Сообщения о смерти") }
]

/** A rule shown as a switch: booleans, and the 26.x fire radius (0 = off). */
const isOn = (v: string, r?: Rule) => (r?.number?.exact ? v === r.number.on : v === 'true' || (/^\d+$/.test(v) && v !== '0'))
const isSwitch = (v: string | null | undefined): v is string => v === 'true' || v === 'false' || (!!v && /^\d+$/.test(v))

export function AdminTab({ serverId }: { serverId: string }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  const online = server?.state.status === 'online'
  // the rules are read through RCON, which connects a moment after the server says it is up
  const rcon = !!server?.state.rconConnected
  const [lists, setLists] = useState<AdminLists | null>(null)
  const [rules, setRules] = useState<Record<string, GameruleValue>>({})
  const [props, setProps] = useState<Record<string, string> | null>(null)
  const [broadcast, setBroadcast] = useState('')
  const [addWl, setAddWl] = useState('')
  const [addOp, setAddOp] = useState('')

  const loadLists = async () => {
    const r = await run(() => api.admin.lists(serverId))
    if (r) setLists(r)
  }
  const loadRules = async () => {
    if (!online) return
    const names = RULES.flatMap((r) => r.names)
    const res = await run(() => api.admin.gamerules(serverId, names))
    if (!res) return
    const map: Record<string, GameruleValue> = {}
    for (const r of RULES) {
      const v = res.find((x) => r.names.includes(x.name) && x.value !== null)
      if (v) map[r.id] = v
    }
    setRules(map)
  }
  useEffect(() => {
    void loadLists()
    void loadRules()
    void api.properties.get(serverId).then(setProps).catch(() => setProps(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, online, rcon])

  const cmd = async (command: string, success: string) => {
    const r = await run(() => api.servers.sendCommand(serverId, command))
    if (r?.ok) useApp.getState().toast('success', success)
    setTimeout(() => void loadLists(), 700)
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-3 gap-4">
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1 [&>section]:shrink-0">
        <Card icon={<Globe2 className="size-4" />} title={t("Мир")} subtitle={online ? t("Команды выполняются сразу") : t("Запустите сервер")}>
          <div className="space-y-3 p-4">
            <ServerPicture serverId={serverId} />
            <HardcoreSwitch serverId={serverId} props={props} onChanged={setProps} />
            {props?.hardcore === 'true' && <HardcoreRunSwitch serverId={serverId} />}
            <div>
              <div className="mb-1.5 text-[11.5px] text-ink-3">{t("Время")}</div>
              <div className="grid grid-cols-4 gap-1.5">
                <Button disabled={!online} icon={<Sunrise className="size-3.5" />} onClick={() => void cmd('time set 0', t("Утро"))}>
                  {t("Утро")}
                </Button>
                <Button disabled={!online} icon={<Sun className="size-3.5" />} onClick={() => void cmd('time set 6000', t("Полдень"))}>
                  {t("День")}
                </Button>
                <Button disabled={!online} icon={<Sunset className="size-3.5" />} onClick={() => void cmd('time set 12000', t("Закат"))}>
                  {t("Закат")}
                </Button>
                <Button disabled={!online} icon={<Moon className="size-3.5" />} onClick={() => void cmd('time set 18000', t("Полночь"))}>
                  {t("Ночь")}
                </Button>
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[11.5px] text-ink-3">{t("Погода")}</div>
              <div className="grid grid-cols-3 gap-1.5">
                <Button disabled={!online} icon={<Sun className="size-3.5" />} onClick={() => void cmd('weather clear', t("Ясно"))}>
                  {t("Ясно")}
                </Button>
                <Button disabled={!online} icon={<CloudRain className="size-3.5" />} onClick={() => void cmd('weather rain', t("Дождь"))}>
                  {t("Дождь")}
                </Button>
                <Button disabled={!online} icon={<CloudLightning className="size-3.5" />} onClick={() => void cmd('weather thunder', t("Гроза"))}>
                  {t("Гроза")}
                </Button>
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[11.5px] text-ink-3">{t("Режим всем, кто онлайн")}</div>
              <div className="grid grid-cols-2 gap-1.5">
                <Button disabled={!online} icon={<Wand2 className="size-3.5" />} onClick={() => void cmd('gamemode creative @a', t("Всем включён творческий режим"))}>
                  {t("Творческий")}
                </Button>
                <Button disabled={!online} icon={<Pickaxe className="size-3.5" />} onClick={() => void cmd('gamemode survival @a', t("Всем включено выживание"))}>
                  {t("Выживание")}
                </Button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="flex-1 text-[12.5px]">{t("Сложность")}</span>
              <Select className="w-40" disabled={!online} defaultValue="" onChange={(e) => e.target.value && void cmd(`difficulty ${e.target.value}`, t("Сложность изменена"))}>
                <option value="">{t("Выбрать…")}</option>
                <option value="peaceful">{t("Мирная")}</option>
                <option value="easy">{t("Лёгкая")}</option>
                <option value="normal">{t("Нормальная")}</option>
                <option value="hard">{t("Сложная")}</option>
              </Select>
            </div>
            <Button className="w-full" disabled={!online} icon={<Save className="size-4" />} onClick={() => void cmd('save-all', t("Мир сохраняется"))}>
              {t("Сохранить мир (save-all)")}
            </Button>
          </div>
        </Card>
        <Card icon={<Megaphone className="size-4" />} title={t("Объявление")} subtitle={t("/say всем игрокам")}>
          <div className="flex gap-2 p-4">
            <Input value={broadcast} disabled={!online} onChange={(e) => setBroadcast(e.target.value)} placeholder={t("Сервер перезагрузится через 5 минут…")} onKeyDown={(e) => e.key === 'Enter' && broadcast.trim() && void cmd(`say ${broadcast}`, t("Отправлено")).then(() => setBroadcast(''))} />
            <Button variant="primary" disabled={!online || !broadcast.trim()} onClick={() => void cmd(`say ${broadcast}`, t("Отправлено")).then(() => setBroadcast(''))}>
              {t("Отправить")}
            </Button>
          </div>
        </Card>
      </div>

      <Card
        className="overflow-y-auto"
        icon={<ListChecks className="size-4" />}
        title={t("Игровые правила")}
        subtitle={online ? t("gamerule — читаются и меняются через RCON") : t("Доступно при запущенном сервере")}
        actions={
          <IconButton title={t("Обновить")} disabled={!online} onClick={() => void loadRules()}>
            <RefreshCw className="size-4" />
          </IconButton>
        }
      >
        <div className="divide-y divide-line-soft">
          {props && (
            <PropertyRow label={t("Защита спавна (строит только админ)")} prop="spawn-protection" props={props} on="16" off="0" onSaved={setProps} serverId={serverId} />
          )}
          {RULES.map((r) => {
            const v = rules[r.id]
            // an older server keeps this in server.properties: the switch writes the file, the server reads it on restart
            if (!v && r.property && props && r.property in props)
              return <PropertyRow key={r.id} label={r.label} prop={r.property} props={props} on="true" off="false" onSaved={setProps} serverId={serverId} />
            return (
              <div key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px]">{r.label}</div>
                  <div className="font-mono text-[10.5px] text-ink-3">{v?.name ?? r.id}</div>
                </div>
                {v && isSwitch(v.value) ? (
                  <Toggle
                    checked={isOn(v.value, r)}
                    onChange={async (on) => {
                      const value = /^\d+$/.test(v.value ?? '') ? (on ? (r.number?.on ?? '1') : (r.number?.off ?? '0')) : String(on)
                      const res = await run(() => api.admin.setGamerule(serverId, v.name, value))
                      if (res?.ok) setRules({ ...rules, [r.id]: { ...v, value } })
                      else if (res) useApp.getState().toast('warning', t("Не удалось изменить"), res.output)
                    }}
                  />
                ) : (
                  <span className="text-[11.5px] text-ink-3">{v?.value ?? '—'}</span>
                )}
              </div>
            )
          })}
        </div>
      </Card>

      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1 [&>section]:shrink-0">
        <Card
          icon={<ShieldCheck className="size-4" />}
          title={t("Белый список")}
          subtitle={lists ? t("{0} игроков", lists.whitelist.length) : ''}
          actions={
            <div className="flex items-center gap-2 text-[12px] text-ink-2">
              {lists?.whitelistEnabled ? <Badge tone="green">{t("ВКЛ")}</Badge> : <Badge>{t("ВЫКЛ")}</Badge>}
              <Toggle checked={!!lists?.whitelistEnabled} disabled={!online} onChange={(v) => void cmd(`whitelist ${v ? 'on' : 'off'}`, v ? t("Whitelist включён") : t("Whitelist выключен"))} />
            </div>
          }
        >
          <div className="flex gap-2 p-3 pb-1">
            <Input value={addWl} disabled={!online} onChange={(e) => setAddWl(e.target.value)} placeholder={t("Ник игрока")} />
            <Button
              icon={<Plus className="size-4" />}
              disabled={!online || !addWl.trim()}
              onClick={async () => {
                await doAction(serverId, { type: 'whitelist-add', player: addWl.trim() }, t("{0} добавлен", addWl))
                setAddWl('')
                setTimeout(() => void loadLists(), 600)
              }}
            >
              {t("Добавить")}
            </Button>
          </div>
          <div className="max-h-48 overflow-y-auto px-3 pb-3">
            {lists?.whitelist.map((p) => (
              <div key={p.name} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-fg/[0.03]">
                <Avatar name={p.name} uuid={p.uuid} size={20} />
                <span className="flex-1 text-[12.5px]">{p.name}</span>
                <button className="rounded p-1 text-ink-3 hover:text-danger-ink disabled:opacity-30" disabled={!online} title={t("Убрать")} onClick={async () => {
                  await doAction(serverId, { type: 'whitelist-remove', player: p.name }, t("{0} удалён из whitelist", p.name))
                  setTimeout(() => void loadLists(), 600)
                }}>
                  <X className="size-3.5" />
                </button>
              </div>
            ))}
            {lists?.whitelist.length === 0 && <div className="py-3 text-center text-[12px] text-ink-3">{t("Список пуст")}</div>}
          </div>
        </Card>

        <Card icon={<Crown className="size-4" />} title={t("Операторы")} subtitle={lists ? `${lists.ops.length} OP` : ''}>
          <div className="flex gap-2 p-3 pb-1">
            <Input value={addOp} disabled={!online} onChange={(e) => setAddOp(e.target.value)} placeholder={t("Ник игрока")} />
            <Button
              icon={<Plus className="size-4" />}
              disabled={!online || !addOp.trim()}
              onClick={async () => {
                await doAction(serverId, { type: 'op', player: addOp.trim() }, t("{0} теперь OP", addOp))
                setAddOp('')
                setTimeout(() => void loadLists(), 600)
              }}
            >
              OP
            </Button>
          </div>
          <div className="max-h-44 overflow-y-auto px-3 pb-3">
            {lists?.ops.map((p) => (
              <div key={p.name} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-fg/[0.03]">
                <Avatar name={p.name} uuid={p.uuid} size={20} />
                <span className="flex-1 text-[12.5px]">{p.name}</span>
                <Badge tone="violet">LVL {p.level}</Badge>
                <button className="rounded p-1 text-ink-3 hover:text-danger-ink disabled:opacity-30" disabled={!online} title={t("Снять OP")} onClick={async () => {
                  await doAction(serverId, { type: 'deop', player: p.name }, t("{0}: OP снят", p.name))
                  setTimeout(() => void loadLists(), 600)
                }}>
                  <UserMinus className="size-3.5" />
                </button>
              </div>
            ))}
            {lists?.ops.length === 0 && <div className="py-3 text-center text-[12px] text-ink-3">{t("Операторов нет")}</div>}
          </div>
        </Card>

        <Card icon={<Gavel className="size-4" />} title={t("Баны")} subtitle={lists ? t("{0} игроков · {1} IP", lists.bannedPlayers.length, lists.bannedIps.length) : ''}>
          <div className="max-h-56 overflow-y-auto p-3">
            {lists?.bannedPlayers.map((b) => (
              <div key={b.name} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-fg/[0.03]">
                <Avatar name={b.name} uuid={b.uuid} size={20} />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px]">{b.name}</div>
                  <div className="truncate text-[11px] text-ink-3">{b.reason}</div>
                </div>
                <Button size="sm" disabled={!online} onClick={async () => {
                  await doAction(serverId, { type: 'pardon', player: b.name }, t("{0} разбанен", b.name))
                  setTimeout(() => void loadLists(), 600)
                }}>
                  Pardon
                </Button>
              </div>
            ))}
            {lists?.bannedIps.map((b) => (
              <div key={b.ip} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-fg/[0.03]">
                <Badge tone="red">IP</Badge>
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[12px]">{b.ip}</div>
                  <div className="truncate text-[11px] text-ink-3">{b.reason}</div>
                </div>
                <Button size="sm" disabled={!online} onClick={async () => {
                  await doAction(serverId, { type: 'pardon-ip', ip: b.ip }, t("IP {0} разбанен", b.ip))
                  setTimeout(() => void loadLists(), 600)
                }}>
                  Pardon
                </Button>
              </div>
            ))}
            {lists && lists.bannedPlayers.length + lists.bannedIps.length === 0 && <div className="py-3 text-center text-[12px] text-ink-3">{t("Банов нет")}</div>}
          </div>
        </Card>
      </div>
    </div>
  )
}

/** A server.properties switch: works with the server stopped too, applied on the next start. */
function PropertyRow({ serverId, label, prop, props, on, off, onSaved }: { serverId: string; label: string; prop: string; props: Record<string, string>; on: string; off: string; onSaved: (p: Record<string, string>) => void }) {
  // a missing line means the server's default, which is "on" for both switches here
  const value = props[prop] ?? on
  const running = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.state.status !== 'offline')
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px]">{label}</div>
        <div className="font-mono text-[10.5px] text-ink-3">
          server.properties · {prop}
          {running ? ` · ${t("после перезапуска")}` : ''}
        </div>
      </div>
      <Toggle
        checked={value !== off}
        onChange={async (v) => {
          const next = v ? on : off
          const saved = await run(async () => (await api.properties.save(serverId, { [prop]: next }), true), running ? t("Сохранено — применится после перезапуска сервера") : t("Сохранено"))
          if (saved) onSaved({ ...props, [prop]: next })
        }}
      />
    </div>
  )
}

/** Any picture → the 64×64 PNG the game shows in its server list (centre square, smooth scaling), as base64. */
async function toServerIcon(file: File): Promise<string> {
  // a data: URL, not a blob: one: the page's CSP allows images from data: only
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
  {
    const img = new Image()
    img.src = url
    await img.decode()
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 64, 64)
    return canvas.toDataURL('image/png').split(',')[1]
  }
}

/** The picture friends see next to the server in Minecraft's server list. */
function ServerPicture({ serverId }: { serverId: string }) {
  const icon = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.iconDataUrl)
  const running = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.state.status !== 'offline')
  const input = useRef<HTMLInputElement>(null)
  const saved = running ? t("Картинка сохранена — друзья увидят её после перезапуска сервера") : t("Картинка сохранена")
  return (
    <div className="flex items-center gap-3">
      <div className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg border border-line bg-elevated">
        {icon ? <img src={icon} alt="" className="size-full [image-rendering:pixelated]" /> : <ImagePlus className="size-4 text-ink-3" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px]">{t("Картинка сервера")}</div>
        <div className="text-[11px] text-ink-3">{t("В списке серверов игры")}</div>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          const png = await toServerIcon(file).catch(() => null)
          if (!png) return useApp.getState().toast('warning', t("Не удалось открыть картинку"))
          await run(() => api.admin.setServerIcon(serverId, png), saved)
        }}
      />
      <Button size="sm" onClick={() => input.current?.click()}>
        {icon ? t("Сменить") : t("Выбрать")}
      </Button>
      {icon && (
        <IconButton title={t("Убрать картинку")} onClick={() => void run(() => api.admin.setServerIcon(serverId, null), t("Картинка убрана"))}>
          <Trash2 className="size-4" />
        </IconButton>
      )}
    </div>
  )
}

/** Hardcore: one life. Changing it on a running server restarts it (the world file is edited while it is stopped). */
function HardcoreSwitch({ serverId, props, onChanged }: { serverId: string; props: Record<string, string> | null; onChanged: (p: Record<string, string>) => void }) {
  const running = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.state.status !== 'offline')
  const [busy, setBusy] = useState(false)
  const on = props?.hardcore === 'true'
  return (
    <label className="flex items-center gap-3">
      <div className="grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-elevated">
        <Skull className="size-4 text-danger" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px]">{t("Хардкор")}</div>
        <div className="text-[11px] text-ink-3">{t("Одна жизнь на игрока")}</div>
      </div>
      <Toggle
        checked={on}
        disabled={!props || busy}
        onChange={async (next) => {
          const ok = await useApp.getState().confirm({
            title: next ? t("Включить хардкор?") : t("Выключить хардкор?"),
            message:
              (next
                ? t("После смерти игрок станет наблюдателем и больше не сможет играть в этом мире. Сложность станет «Сложная», поменять её будет нельзя.")
                : t("Игроки снова смогут возрождаться. Те, кто уже стал наблюдателем, останутся им, пока вы не смените им режим во вкладке «Игроки»."))
              + (running ? ' ' + t("Сервер перезапустится.") : ''),
            confirmLabel: next ? t("Включить") : t("Выключить")
          })
          if (!ok.ok) return
          setBusy(true)
          try {
            const done = await run(async () => (await api.admin.setHardcore(serverId, next), true), next ? t("Хардкор включён") : t("Хардкор выключен"))
            if (done && props) onChanged({ ...props, hardcore: String(next), ...(next ? { difficulty: 'hard' } : {}) })
          } finally {
            setBusy(false)
          }
        }}
      />
    </label>
  )
}

/** Hardcore runs: wipe the world when everyone has died. Only offered while hardcore is on. */
function HardcoreRunSwitch({ serverId }: { serverId: string }) {
  const hrun = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.config.hardcoreRun)
  const on = !!hrun?.wipe
  return (
    <label className="ml-[52px] flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px]">{t("Удалять мир, когда все погибли")}</div>
        <div className="text-[11px] text-ink-3">
          {on && hrun ? t("Забег №{0} · с {1} · смертей: {2}", hrun.run, formatDateTime(hrun.startedAt).split(',')[0], hrun.deaths.length) : t("И начинать новый забег")}
        </div>
      </div>
      <Toggle
        checked={on}
        onChange={async (next) => {
          if (next) {
            const ok = await useApp.getState().confirm({
              title: t("Удалять мир, когда все погибли?"),
              message: t(
                "Когда погибнут все, кто играл в этом мире за последние 7 дней, начнётся отсчёт 60 секунд: отменить удаление можно здесь или в Telegram. Потом мир уйдёт на кладбище (хранятся 3 последних мира), все бэкапы сервера удалятся, а сервер запустится с новым миром."
              ),
              confirmLabel: t("Включить")
            })
            if (!ok.ok) return
          }
          await run(() => api.admin.setHardcoreWipe(serverId, next), next ? t("Забег начался: удачи") : t("Мир больше не удаляется"))
        }}
      />
    </label>
  )
}

