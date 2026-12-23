import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, ChevronDown, Clock, Copy, CopyPlus, FolderOpen, Globe2, Home, Link2, Network, Play, RotateCw, Settings2, Share2, Square, Wrench } from 'lucide-react'
import { SERVER_TYPE_LABELS, formatDuration } from '@shared/minecraft'
import type { LocalAddress, ServerSummary, TunnelStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { useNow } from '../lib/hooks'
import { ServerIcon } from './ServerIcon'
import { statusMeta } from './Status'
import { Badge, Button, IconButton, cx } from './ui'
import { copyText } from '../lib/storage'
import { dateLocale, t } from '@shared/i18n'
import { HEALTH } from '../dialogs/WatchdogSection'
import { useCan } from '../access'
import { isPlayitAddress } from '../dialogs/TunnelPanel'

export function ServerHeader({ server }: { server: ServerSummary }) {
  const now = useNow(1000)
  const { config, state } = server
  const id = config.id
  const canNetwork = useCan('network.manage', id)
  const st = state.status
  const running = st === 'starting' || st === 'online' || st === 'stopping'
  // by server id: the header stays when another server is opened
  const [restarting, setRestarting] = useState<string | null>(null)
  // the checks before the start (mods, Java) can take a while: the button answers the click at once
  const [preparing, setPreparing] = useState<string | null>(null)
  const uptime = state.startedAt ? formatDuration(now - state.startedAt) : '—'
  const openDialog = useApp((s) => s.openDialog)

  const statusTone = state.sleeping && st === 'offline' ? 'blue' : st === 'online' ? 'green' : st === 'crashed' ? 'red' : st === 'offline' ? 'gray' : 'yellow'

  return (
    // in a small window the buttons go to a second line instead of squeezing the name and covering the address
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-6 pt-5 pb-4">
      <div className="flex min-w-0 flex-[1_1_440px] items-center gap-4">
      <ServerIcon preset={config.icon} dataUrl={server.iconDataUrl} size={46} className="shrink-0 shadow-lg shadow-black/30" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2.5">
          <h1 title={config.name} className="truncate text-[21px] font-bold tracking-tight">{config.name}</h1>
          <Badge tone={statusTone}>
            {statusMeta(st, state.sleeping).label}
            {st === 'online' && ` · ${state.playersOnline}/${state.maxPlayers}`}
          </Badge>
          <Badge tone="gray">
            {SERVER_TYPE_LABELS[config.type]} {config.version}
          </Badge>
          {state.rconConnected && <Badge tone="blue" title={t("RCON подключён: TPS, живые данные игроков")}>RCON</Badge>}
          {config.clonedFrom && <CloneOrigin from={config.clonedFrom} />}
          {state.health && state.health !== 'offline' && (
            <Badge tone={HEALTH[state.health].tone} title={t("Watchdog следит за сервером")}>
              Watchdog · {HEALTH[state.health].label()}
            </Badge>
          )}
        </div>
        <div className="mt-1 flex items-center gap-4 text-[12px] text-ink-3">
          <span className="flex shrink-0 items-center gap-1.5">
            <Clock className="size-3.5" /> {t("Аптайм:")} <span className="text-ink-2 tabular-nums">{running ? uptime : '—'}</span>
          </span>
          <AddressMenu server={server} />
          {state.lastError && !running && <span className="truncate text-danger-ink">⚠ {state.lastError}</span>}
        </div>
      </div>
      </div>

      <div className="flex items-center gap-2">
        {canNetwork && (
          <Button data-tour="friends" icon={<Share2 className="size-4" />} onClick={() => openDialog({ kind: 'connect', id })} title={t("Как друзьям подключиться к серверу")}>
            <span className="max-[1480px]:hidden">{t("Друзьям")}</span>
          </Button>
        )}
        {!api.isWeb && (
          <IconButton title={t("Открыть папку сервера")} onClick={() => void run(() => api.servers.openFolder(id))}>
          <FolderOpen className="size-4" />
        </IconButton>
        )}
        <IconButton title={t("Создать копию: тестовый сервер с теми же модами и настройками")} onClick={() => openDialog({ kind: 'clone', id })}>
          <CopyPlus className="size-4" />
        </IconButton>
        <IconButton title={t("Перенос мира: загрузить свой мир или забрать мир сервера")} onClick={() => openDialog({ kind: 'world', id })}>
          <ArrowLeftRight className="size-4" />
        </IconButton>
        <IconButton title={t("Инструменты: лаги, прогрузка мира, карта")} onClick={() => openDialog({ kind: 'tools', id })}>
          <Wrench className="size-4" />
        </IconButton>
        <IconButton title={t("Настройки запуска")} onClick={() => openDialog({ kind: 'server-settings', id })}>
          <Settings2 className="size-4" />
        </IconButton>
        <IconButton title={t("Перезапустить")} disabled={st !== 'online'} onClick={() => void run(() => api.servers.restart(id))}>
          <RotateCw className="size-4" />
        </IconButton>
        <div className="mx-1 h-6 w-px bg-line" />
        <div data-tour="server-controls" className="flex items-center gap-2">
        <Button
          variant="success-solid"
          size="lg"
          icon={<Play className="size-4 fill-current" />}
          disabled={running}
          loading={st === 'starting' || preparing === id}
          onClick={async () => {
            setPreparing(id)
            try {
              await run(() => api.servers.start(id))
            } finally {
              setPreparing((x) => (x === id ? null : x))
            }
          }}
        >
          START
        </Button>
        <Button
          variant="stop-soft"
          size="lg"
          icon={<Square className="size-3.5 fill-current" />}
          disabled={st !== 'online' && st !== 'starting' && !state.sleeping}
          title={state.sleeping ? t("Сервер спит. STOP — перестать ждать игроков и закрыть порт") : undefined}
          loading={st === 'stopping'}
          onClick={() => void run(() => api.servers.stop(id))}
        >
          STOP
        </Button>
        <Button
          variant="accent-soft"
          size="lg"
          icon={<RotateCw className="size-4" />}
          disabled={st !== 'online'}
          // spins only for a restart started here (not for a plain STOP or START)
          loading={restarting === id}
          title={t("Перезапустить сервер с сохранением мира")}
          onClick={async () => {
            setRestarting(id)
            try {
              await run(() => api.servers.restart(id))
            } finally {
              setRestarting((x) => (x === id ? null : x))
            }
          }}
        >
          RELOAD
        </Button>
        </div>
      </div>
    </div>
  )
}

/** «Копия» badge: which server this was copied from and when; a click opens the original if it still exists. */
function CloneOrigin({ from }: { from: NonNullable<ServerSummary['config']['clonedFrom']> }) {
  const exists = useApp((s) => s.servers.some((x) => x.config.id === from.id))
  const when = new Date(from.at).toLocaleDateString(dateLocale())
  const title = t("Копия сервера «{0}» от {1} ({2})", from.name, when, from.mode === 'full' ? t("полная") : t("с новым миром"))
  return exists ? (
    <button className="rounded-md" title={`${title}. ${t("Нажмите, чтобы открыть оригинал")}`} onClick={() => useApp.getState().select(from.id)}>
      <Badge tone="violet">{t("Копия")}</Badge>
    </button>
  ) : (
    <Badge tone="violet" title={`${title}. ${t("Оригинал удалён")}`}>
      {t("Копия")}
    </Badge>
  )
}

/** Server address in the header: a click opens every way to reach this server (home network, Radmin VPN…, internet). */
function AddressMenu({ server }: { server: ServerSummary }) {
  const [open, setOpen] = useState(false)
  const [addrs, setAddrs] = useState<{ lan: string; vpn: LocalAddress[] } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const toast = useApp((s) => s.toast)
  const openDialog = useApp((s) => s.openDialog)
  const address = server.state.address
  const port = address.split(':').pop() || '25565'
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null)
  // the built-in tunnel: its address is offered only while it works (an address typed in by hand is always shown)
  const builtIn = !!tunnel?.linked && isPlayitAddress(server.config.tunnelAddress)
  const tunnelOn = tunnel?.state === 'running' && String(tunnel.port ?? port) === port
  const tunnelWorks = tunnelOn && tunnel.check === 'ok'

  useEffect(() => {
    if (!open) return
    void api.network.tunnelStatus().then(setTunnel, () => setTunnel({ state: 'off', addresses: [], lines: [] }))
    return api.on('tunnel', setTunnel)
  }, [open])

  useEffect(() => {
    if (!open) return
    void api.network.addresses().then(setAddrs, () => setAddrs(null))
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const copy = (value: string) => {
    copyText(value)
    toast('success', t("Адрес скопирован"), value)
    setOpen(false)
  }

  return (
    <div ref={ref} className="relative shrink-0">
      <button className="group flex items-center gap-1.5 hover:text-ink-2" title={t("Адреса сервера")} onClick={() => setOpen(!open)}>
        <Link2 className="size-3.5" />
        <span className="font-mono text-ink-2">{address}</span>
        <ChevronDown className={cx('size-3 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-50 mt-1.5 w-[400px] rounded-xl border border-line bg-elevated p-1.5 shadow-2xl shadow-black/50 animate-fade-in">
          <div className="px-2 pt-1 pb-1.5 text-[11px] text-ink-3">{t("Какой адрес дать другу? Нажмите, чтобы скопировать")}</div>
          <AddressItem
            icon={<Home className="size-4" />}
            label={t("Домашняя сеть / Wi‑Fi")}
            value={`${addrs?.lan ?? address.split(':')[0]}:${port}`}
            note={t("Для тех, кто подключён к вашему роутеру")}
            onCopy={copy}
          />
          {builtIn && !tunnelWorks && (
            <button
              className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-fg/5"
              onClick={() => {
                setOpen(false)
                openDialog({ kind: 'connect', id: server.config.id })
              }}
            >
              <Globe2 className="mt-0.5 size-4 shrink-0 text-ink-3" />
              <span className="min-w-0">
                <span className="block text-[12.5px] text-ink">{t("Туннель playit.gg")} →</span>
                <span className="block text-[11px] text-ink-3">{!tunnelOn ? t("Сейчас выключен. Включите его в окне «Друзьям», и здесь появится адрес") : tunnel?.check === 'server-off' ? t("Запустите сервер, и здесь появится адрес") : t("Адрес ещё не отвечает, подробности в окне «Друзьям»")}</span>
              </span>
            </button>
          )}
          {server.config.tunnelAddress && tunnel && (!builtIn || tunnelWorks) && (
            <AddressItem icon={<Globe2 className="size-4" />} label={t("Туннель playit.gg")} value={server.config.tunnelAddress} note={t("Для друзей из интернета, порты не нужны")} onCopy={copy} />
          )}
          {addrs?.vpn.map((v) => (
            <AddressItem key={v.address} icon={<Network className="size-4" />} label={v.name} value={`${v.address}:${port}`} note={t("Для друзей в той же сети {0}", v.name)} onCopy={copy} />
          ))}
          <button
            className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-fg/5"
            onClick={() => {
              setOpen(false)
              openDialog({ kind: 'connect', id: server.config.id })
            }}
          >
            <Globe2 className="mt-0.5 size-4 shrink-0 text-ink-3" />
            <span className="min-w-0">
              <span className="block text-[12.5px] text-ink">{t("Через интернет")} →</span>
              <span className="block text-[11px] text-ink-3">{t("Внешний IP, открытие порта и проверка — в окне «Друзьям»")}</span>
            </span>
          </button>
        </div>
      )}
    </div>
  )
}

function AddressItem({ icon, label, value, note, onCopy }: { icon: ReactNode; label: string; value: string; note: string; onCopy: (v: string) => void }) {
  return (
    <button className="group flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-fg/5" onClick={() => onCopy(value)}>
      <span className="mt-0.5 shrink-0 text-ink-3">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-3 text-[12.5px] whitespace-nowrap text-ink">
          {label}
          <span className="font-mono text-[12px] text-ink-2">{value}</span>
        </span>
        <span className="block text-[11px] text-ink-3">{note}</span>
      </span>
      <Copy className="mt-0.5 size-3.5 shrink-0 text-ink-3 opacity-0 group-hover:opacity-100" />
    </button>
  )
}
