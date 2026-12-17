import { clsx } from 'clsx'
import { ChevronsUpDown, Cloud, Download, Plus, RefreshCw, Settings, SlidersHorizontal, Sparkles, Star, Users } from 'lucide-react'
import { SERVER_TYPE_LABELS } from '@shared/minecraft'
import { useApp } from '../store'
import { ServerIcon } from './ServerIcon'
import { LogoMark } from './Logo'
import { StatusDot, statusMeta } from './Status'
import { Button, ProgressBar } from './ui'
import { api } from '../api'
import { t } from '@shared/i18n'
import { useAppearance } from '../appearance'
import { ROLE_LABEL } from '../dialogs/UsersDialog'
import { HEALTH } from '../dialogs/WatchdogSection'
import { checkForUpdates, downloadUpdateManually, installUpdate } from '../updates'

function UpdateBanner() {
  const update = useApp((s) => s.update)
  if (!update || (update.state !== 'ready' && update.state !== 'downloading' && update.state !== 'error')) return null
  if (update.state === 'error')
    return (
      <div className="mb-2.5 rounded-xl border border-line-soft bg-elevated/60 p-2.5 animate-fade-in">
        <div className="text-[12px] font-semibold">{t("Не удалось проверить обновления")}</div>
        <div className="mt-2 flex gap-1.5">
          <Button size="sm" className="flex-1" icon={<RefreshCw className="size-3.5" />} onClick={() => void checkForUpdates()}>
            {t("Ещё раз")}
          </Button>
          <Button size="sm" className="flex-1" icon={<Download className="size-3.5" />} onClick={downloadUpdateManually}>
            {t("Скачать")}
          </Button>
        </div>
      </div>
    )
  return (
    <div className="mb-2.5 rounded-xl border border-brand/35 bg-brand/10 p-2.5 animate-fade-in">
      <div className="flex items-center gap-2 text-[12px] font-semibold">
        <Sparkles className="size-3.5 text-brand" />
        {update.state === 'ready' ? t("Обновление {0} готово", update.version) : t("Загрузка обновления {0}…", update.version ?? '')}
      </div>
      {update.state === 'ready' ? (
        <Button
          size="sm"
          variant="primary"
          className="mt-2 w-full"
          onClick={() => void installUpdate()}
        >
          {t("Перезапустить и обновить")}
        </Button>
      ) : (
        <ProgressBar value={update.progress ?? 0} className="mt-2" />
      )}
    </div>
  )
}

/** Always visible: "check for updates now", turns into "update" when a new version is downloaded. */
function UpdateButton() {
  const update = useApp((s) => s.update)
  const version = useApp((s) => s.info?.version)
  const ready = update?.state === 'ready'
  const busy = update?.state === 'checking' || update?.state === 'downloading'
  return (
    <button
      className={clsx('relative rounded-md p-1.5 hover:bg-elevated', ready ? 'text-brand' : 'text-ink-3 hover:text-ink')}
      title={ready ? t("Перезапустить и обновить до {0}", update?.version ?? '') : `${t("Обновить программу")} (BlockPilot ${version ?? ''})`}
      disabled={busy}
      onClick={() => void (ready ? installUpdate() : checkForUpdates())}
    >
      {ready ? <Download className="size-4" /> : <RefreshCw className={clsx('size-4', busy && 'animate-spin')} />}
      {ready && <span className="absolute top-0.5 right-0.5 size-2 rounded-full bg-brand" />}
    </button>
  )
}

function AddButton() {
  const openDialog = useApp((s) => s.openDialog)
  const cloud = useApp((s) => s.cloud)
  const count = useApp((s) => s.servers.length)
  const max = cloud?.enabled ? cloud.maxServers : null
  const full = max !== null && max !== undefined && count >= max
  return (
    <>
      <Button className="w-full" icon={full ? <Star className="size-4" /> : <Plus className="size-4" />} variant={full ? 'warn' : 'secondary'} onClick={() => openDialog(full ? { kind: 'limit' } : { kind: 'add' })}>
        {full ? t("Увеличить лимит") : t("Добавить сервер")}
      </Button>
      {max !== null && max !== undefined && (
        <div className="mt-1.5 text-center text-[10.5px] text-ink-3">
          {t("Серверов:")} {count} {t("из")} {max}
        </div>
      )}
    </>
  )
}

export function Sidebar() {
  const servers = useApp((s) => s.servers)
  const selectedId = useApp((s) => s.selectedId)
  const select = useApp((s) => s.select)
  const openDialog = useApp((s) => s.openDialog)
  const me = useApp((s) => s.me)
  const online = servers.filter((s) => s.state.status === 'online').length
  // several people on one panel: only owners open the app settings; others get their own account
  const openSettings = () => openDialog(me?.multiUser && me.role !== 'owner' ? { kind: 'users' } : { kind: 'app-settings' })
  const canCreate = !me?.multiUser || me.permissions.includes('server.create')
  const mode = useAppearance((s) => s.a.sidebar)
  const edge = mode === 'right' ? 'border-l' : 'border-r'

  if (mode === 'icons')
    return (
      <aside className={clsx('flex w-[68px] shrink-0 flex-col items-center border-line-soft bg-sidebar py-3', edge)}>
        <button className="rounded-xl p-1.5 transition-colors hover:bg-elevated" onClick={openSettings} title={t("Настройки приложения")}>
          <LogoMark size={34} />
        </button>
        <nav className="mt-3 flex min-h-0 w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto px-2 pb-2">
          {servers.map((s) => {
            const active = s.config.id === selectedId
            const st = s.state.status
            const meta = statusMeta(st, s.state.sleeping)
            return (
              <button
                key={s.config.id}
                onClick={() => select(s.config.id)}
                title={`${s.config.name} — ${meta.label}${st === 'online' ? ` (${s.state.playersOnline}/${s.state.maxPlayers})` : ''}`}
                className={clsx('relative rounded-xl p-1.5 transition-colors', active ? 'bg-elevated' : 'hover:bg-fg/[0.035]')}
              >
                {active && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-brand" />}
                <ServerIcon preset={s.config.icon} dataUrl={s.iconDataUrl} size={34} className={clsx(st !== 'online' && st !== 'starting' && 'opacity-60 grayscale-[45%]')} />
                {st === 'starting' && <span className="absolute inset-0.5 animate-spin rounded-[10px] border-2 border-warn/80 border-t-transparent" />}
                <span className="absolute right-1 bottom-1">
                  <StatusDot status={st} sleeping={s.state.sleeping} />
                </span>
              </button>
            )
          })}
        </nav>
        <div className="flex flex-col items-center gap-1 border-t border-line-soft pt-2">
          {canCreate && (
            <button className="rounded-md p-2 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Добавить сервер")} onClick={() => openDialog({ kind: 'add' })}>
              <Plus className="size-4" />
            </button>
          )}
          <button className="rounded-md p-2 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Настройки приложения")} onClick={openSettings}>
            <Settings className="size-4" />
          </button>
        </div>
      </aside>
    )

  return (
    <aside className={clsx('flex w-[264px] shrink-0 flex-col border-line-soft bg-sidebar', edge)}>
      <button
        className="mx-3 mt-3 flex items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-elevated"
        onClick={openSettings}
        title={t("Настройки приложения")}
      >
        <LogoMark size={36} />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-bold leading-tight tracking-tight">BlockPilot</div>
          <div className="truncate text-[11.5px] text-ink-3">{t("Серверов онлайн:")} {online}/{servers.length}</div>
        </div>
        <ChevronsUpDown className="size-4 text-ink-3" />
      </button>

      <div className="mx-3 mt-3 mb-1 flex items-center justify-between px-2 text-[10.5px] font-semibold tracking-wider text-ink-3 uppercase">
        <span>{t("Серверы")}</span>
        <span>{servers.length}</span>
      </div>
      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
        {servers.map((s) => {
          const active = s.config.id === selectedId
          const st = s.state.status
          const meta = statusMeta(st, s.state.sleeping)
          return (
            <button
              key={s.config.id}
              onClick={() => select(s.config.id)}
              className={clsx(
                'group relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-all duration-150',
                active ? 'bg-elevated shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]' : 'hover:bg-fg/[0.035]'
              )}
            >
              {active && <span className="absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r bg-brand" />}
              <div className="relative">
                <ServerIcon
                  preset={s.config.icon}
                  dataUrl={s.iconDataUrl}
                  size={34}
                  className={clsx('transition-[filter,opacity]', st !== 'online' && st !== 'starting' && 'opacity-60 grayscale-[45%]')}
                />
                {st === 'starting' && <span className="absolute -inset-1 animate-spin rounded-[9px] border-2 border-warn/80 border-t-transparent" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-semibold">{s.config.name}</span>
                  {s.config.version && <span className="shrink-0 text-[11px] text-ink-3">[{s.config.version}]</span>}
                  {s.config.clonedFrom && (
                    <span className="shrink-0 rounded bg-[#8b5cf6]/15 px-1 text-[9.5px] font-semibold tracking-wide text-violet-ink uppercase" title={t("Копия сервера «{0}»", s.config.clonedFrom.name)}>
                      {t("копия")}
                    </span>
                  )}
                </div>
                <div className={clsx('mt-0.5 flex items-center gap-1.5 text-[11.5px]', meta.text)}>
                  <StatusDot status={st} sleeping={s.state.sleeping} />
                  <span>{meta.label}</span>
                  {s.state.health && ['unresponsive', 'degraded', 'recovering', 'maintenance'].includes(s.state.health) && (
                    <span className={clsx('rounded px-1 text-[10px] font-semibold', s.state.health === 'unresponsive' ? 'bg-danger/15 text-danger-ink' : s.state.health === 'recovering' ? 'bg-[#8b5cf6]/15 text-violet-ink' : s.state.health === 'maintenance' ? 'bg-info/15 text-info-ink' : 'bg-warn/15 text-warn')} title={t("Watchdog: {0}", HEALTH[s.state.health].label())}>
                      {HEALTH[s.state.health].label()}
                    </span>
                  )}
                  {st === 'online' && (
                    <span className="text-ink-3">
                      ({s.state.playersOnline}/{s.state.maxPlayers})
                    </span>
                  )}
                  <span className="ml-auto truncate text-[10.5px] text-ink-3 opacity-0 transition-opacity group-hover:opacity-100">
                    {SERVER_TYPE_LABELS[s.config.type]}
                  </span>
                </div>
              </div>
            </button>
          )
        })}
        {servers.length === 0 && <div className="px-2 py-6 text-center text-[12px] text-ink-3">{t("Серверов пока нет — добавьте первый.")}</div>}
      </nav>

      <div className="border-t border-line-soft p-3">
        <UpdateBanner />
        {canCreate && <AddButton />}
        {!api.isWeb && (
          <button
            className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-ink-3 transition-colors hover:bg-elevated hover:text-ink"
            title={t("Бесплатный сервер в Oracle Cloud: Minecraft работает, даже когда твой компьютер выключен")}
            onClick={() => openDialog({ kind: 'vps' })}
          >
            <Cloud className="size-3.5" />
            {t("Сервер 24/7 бесплатно")}
          </button>
        )}
        <div className="mt-3 flex items-center gap-2.5 px-1">
          <div className="relative flex size-8 items-center justify-center rounded-full bg-gradient-to-br from-elevated to-panel text-ink-2">
            <Users className="size-4" />
            <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-sidebar bg-brand" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12px] font-medium">{me?.multiUser ? me.displayName : t("Локальная панель")}</div>
            <div className="truncate text-[11px] text-ink-3">{me?.multiUser ? ROLE_LABEL[me.role]() : t("Администратор")}</div>
          </div>
          {!api.isWeb && <UpdateButton />}
          <button className="rounded-md p-1.5 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Настройки сервера")} onClick={() => {
            const id = useApp.getState().selectedId
            if (id) openDialog({ kind: 'server-settings', id })
          }}>
            <SlidersHorizontal className="size-4" />
          </button>
          <button className="rounded-md p-1.5 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Настройки приложения")} onClick={openSettings}>
            <Settings className="size-4" />
          </button>
        </div>
        <p className="mt-2.5 px-1 text-[10px] leading-snug text-ink-3/80" title="NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.">
          {t("Неофициальное приложение. Не одобрено Mojang/Microsoft и не связано с ними.")}
        </p>
      </div>
    </aside>
  )
}
