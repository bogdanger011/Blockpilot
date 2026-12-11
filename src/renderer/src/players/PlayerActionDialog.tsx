// Dialogs for player actions that need input: kick/ban reason, teleport, give item, gamemode, message, mute.
import type { ReactElement } from 'react'
import { useState } from 'react'
import { create } from 'zustand'
import { Ban, Gavel, Gift, MapPin, MessageSquare, MicOff, Gamepad2, UserX } from 'lucide-react'
import type { Gamemode, PlayerAction, PlayerInfo } from '@shared/types'
import { COMMON_ITEMS } from '@shared/minecraft'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Field, Input, Modal, Segmented, Select } from '../components/ui'
import { t } from '@shared/i18n'

export type ActionKind = 'kick' | 'ban' | 'ban-ip' | 'tp' | 'give' | 'gamemode' | 'message' | 'mute'

interface PlayerUi {
  drawer: string | null
  action: { kind: ActionKind; player: PlayerInfo; id: number } | null
  openDrawer(name: string | null): void
  openAction(kind: ActionKind, player: PlayerInfo): void
  closeAction(): void
}

export const usePlayerUi = create<PlayerUi>((set) => ({
  drawer: null,
  action: null,
  openDrawer: (drawer) => set({ drawer }),
  openAction: (kind, player) => set((s) => ({ action: { kind, player, id: (s.action?.id ?? 0) + 1 } })),
  closeAction: () => set({ action: null })
}))

/** Executes a player action and reports the server's answer in a toast. */
export async function doAction(serverId: string, action: PlayerAction, success: string): Promise<boolean> {
  const r = await run(() => api.players.action(serverId, action))
  if (!r) return false
  const toast = useApp.getState().toast
  if (r.ok) toast('success', success, r.output?.trim() || (r.via === 'stdin' ? t("Команда отправлена в консоль") : undefined))
  else toast('warning', t("Сервер ответил ошибкой"), r.output || r.error)
  return r.ok
}

const META: Record<ActionKind, { title: string; icon: ReactElement }> = {
  kick: { title: t("Кикнуть игрока"), icon: <UserX className="size-4" /> },
  ban: { title: t("Забанить игрока"), icon: <Gavel className="size-4" /> },
  'ban-ip': { title: t("Бан по IP"), icon: <Ban className="size-4" /> },
  tp: { title: t("Телепортация"), icon: <MapPin className="size-4" /> },
  give: { title: t("Выдать предмет"), icon: <Gift className="size-4" /> },
  gamemode: { title: t("Режим игры"), icon: <Gamepad2 className="size-4" /> },
  message: { title: t("Личное сообщение"), icon: <MessageSquare className="size-4" /> },
  mute: { title: t("Замутить игрока"), icon: <MicOff className="size-4" /> }
}

const DIMENSIONS = [
  { value: 'minecraft:overworld', label: 'Overworld' },
  { value: 'minecraft:the_nether', label: 'Nether' },
  { value: 'minecraft:the_end', label: 'End' }
]

export function PlayerActionDialog({ serverId }: { serverId: string }) {
  const action = usePlayerUi((s) => s.action)
  if (!action) return null
  return <ActionForm key={action.id} serverId={serverId} kind={action.kind} player={action.player} />
}

function ActionForm({ serverId, kind, player }: { serverId: string; kind: ActionKind; player: PlayerInfo }) {
  const close = usePlayerUi((s) => s.closeAction)
  const players = useApp((s) => s.players[serverId] ?? [])
  const [reason, setReason] = useState('')
  const [alsoIp, setAlsoIp] = useState(false)
  const [target, setTarget] = useState(kind === 'ban-ip' ? (player.ip ?? player.name) : '')
  const [tpMode, setTpMode] = useState<'to' | 'here' | 'coords'>('to')
  const [coords, setCoords] = useState({
    x: player.pos ? String(Math.round(player.pos.x)) : '',
    y: player.pos ? String(Math.round(player.pos.y)) : '',
    z: player.pos ? String(Math.round(player.pos.z)) : '',
    dim: player.pos?.dimension ?? 'minecraft:overworld'
  })
  const [item, setItem] = useState('diamond')
  const [count, setCount] = useState('1')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const others = players.filter((p) => p.online && p.name !== player.name)

  const submit = async () => {
    setBusy(true)
    let ok = false
    const name = player.name
    switch (kind) {
      case 'kick':
        ok = await doAction(serverId, { type: 'kick', player: name, reason }, t("{0} кикнут", name))
        break
      case 'ban':
        ok = await doAction(serverId, { type: 'ban', player: name, reason }, t("{0} забанен", name))
        if (ok && alsoIp && player.ip) await doAction(serverId, { type: 'ban-ip', target: player.ip, reason }, t("IP {0} забанен", player.ip))
        break
      case 'ban-ip':
        ok = await doAction(serverId, { type: 'ban-ip', target: target.trim(), reason }, t("IP-бан: {0}", target))
        break
      case 'mute':
        ok = await doAction(serverId, { type: 'mute', player: name, reason }, t("{0} в муте", name))
        break
      case 'tp':
        if (tpMode === 'coords') {
          ok = await doAction(
            serverId,
            { type: 'tp-coords', player: name, x: Number(coords.x), y: Number(coords.y), z: Number(coords.z), dimension: coords.dim },
            t("{0} телепортирован", name)
          )
        } else if (target) {
          ok = await doAction(
            serverId,
            tpMode === 'to' ? { type: 'tp-to-player', player: name, target } : { type: 'tp-player-here', player: name, target },
            tpMode === 'to' ? `${name} → ${target}` : `${target} → ${name}`
          )
        }
        break
      case 'give':
        ok = await doAction(serverId, { type: 'give', player: name, item, count: Number(count) || 1 }, t("Выдано: {0} ×{1}", item, count))
        break
      case 'message':
        ok = await doAction(serverId, { type: 'message', player: name, text }, t("Сообщение отправлено"))
        break
      case 'gamemode':
        break
    }
    setBusy(false)
    if (ok) close()
  }

  const setMode = async (mode: Gamemode) => {
    if (await doAction(serverId, { type: 'gamemode', player: player.name, mode }, t("Режим {0}: {1}", player.name, mode))) close()
  }

  return (
    <Modal
      open
      onClose={close}
      width={460}
      icon={META[kind].icon}
      title={META[kind].title}
      subtitle={player.name}
      footer={
        kind === 'gamemode' ? undefined : (
          <>
            <Button variant="ghost" onClick={close}>
              {t("Отмена")}
            </Button>
            <Button
              variant={kind === 'ban' || kind === 'ban-ip' || kind === 'kick' ? 'danger-solid' : 'primary'}
              loading={busy}
              disabled={(kind === 'tp' && tpMode !== 'coords' && !target) || (kind === 'message' && !text.trim()) || (kind === 'ban-ip' && !target.trim())}
              onClick={() => void submit()}
            >
              {kind === 'kick' ? t("Кикнуть") : kind === 'ban' || kind === 'ban-ip' ? t("Забанить") : kind === 'mute' ? t("Замутить") : t("Выполнить")}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3">
        {(kind === 'kick' || kind === 'ban' || kind === 'ban-ip' || kind === 'mute') && (
          <>
            {kind === 'ban-ip' && (
              <Field label={t("Ник или IP")}>
                <Input value={target} onChange={(e) => setTarget(e.target.value)} autoFocus />
              </Field>
            )}
            <Field label={t("Причина (необязательно)")}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("Например: гриферство")} autoFocus={kind !== 'ban-ip'} onKeyDown={(e) => e.key === 'Enter' && void submit()} />
            </Field>
            {kind === 'ban' && player.ip && (
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px]">
                <input type="checkbox" className="size-4 accent-[#22c55e]" checked={alsoIp} onChange={(e) => setAlsoIp(e.target.checked)} />
                {t("Также забанить IP")} <span className="font-mono text-ink-2">{player.ip}</span>
              </label>
            )}
            {kind === 'mute' && <p className="text-[11.5px] text-ink-3">{t("Мут работает через плагин (EssentialsX / LiteBans) на Paper, Spigot или Purpur.")}</p>}
          </>
        )}
        {kind === 'tp' && (
          <>
            <Segmented
              value={tpMode}
              onChange={setTpMode}
              options={[
                { value: 'to', label: t("К игроку") },
                { value: 'here', label: t("Игрока к нему") },
                { value: 'coords', label: t("По координатам") }
              ]}
            />
            {tpMode !== 'coords' ? (
              <Field label={tpMode === 'to' ? t("Телепортировать {0} к…", player.name) : t("Притянуть к {0}…", player.name)}>
                <Select value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">{t("Выберите игрока")}</option>
                  {others.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <div className="grid grid-cols-4 gap-2">
                {(['x', 'y', 'z'] as const).map((k) => (
                  <Field key={k} label={k.toUpperCase()}>
                    <Input value={coords[k]} onChange={(e) => setCoords({ ...coords, [k]: e.target.value })} inputMode="numeric" />
                  </Field>
                ))}
                <Field label={t("Мир")}>
                  <Select value={coords.dim} onChange={(e) => setCoords({ ...coords, dim: e.target.value })}>
                    {DIMENSIONS.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}
          </>
        )}
        {kind === 'give' && (
          <div className="grid grid-cols-[1fr_90px] gap-2">
            <Field label={t("ID предмета")} hint={t("Например diamond_sword или minecraft:elytra")}>
              <Input list="cc-items" value={item} onChange={(e) => setItem(e.target.value)} autoFocus />
              <datalist id="cc-items">
                {COMMON_ITEMS.map((i) => (
                  <option key={i} value={i} />
                ))}
              </datalist>
            </Field>
            <Field label={t("Кол-во")}>
              <Input value={count} onChange={(e) => setCount(e.target.value)} inputMode="numeric" />
            </Field>
          </div>
        )}
        {kind === 'message' && (
          <Field label={t("Текст")}>
            <Input value={text} onChange={(e) => setText(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Enter' && void submit()} />
          </Field>
        )}
        {kind === 'gamemode' && (
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['survival', t("Выживание")],
                ['creative', t("Творческий")],
                ['adventure', t("Приключение")],
                ['spectator', t("Наблюдатель")]
              ] as [Gamemode, string][]
            ).map(([m, label]) => (
              <Button key={m} variant={player.gamemode === m ? 'primary' : 'secondary'} size="lg" onClick={() => void setMode(m)}>
                {label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
