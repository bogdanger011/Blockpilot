// Hybrid backups UI: independent Auto (interval + FIFO rotation) and Manual (unlimited) backups.
import { useEffect, useMemo, useState } from 'react'
import { Archive, ArchiveRestore, HardDriveUpload, Clock, FolderOpen, Hand, Info, Map as MapIcon, Pause, Play, Plus, RefreshCw, Timer, Trash2, ArrowLeftRight } from 'lucide-react'
import { AreaRollbackDialog } from '../dialogs/AreaRollbackDialog'
import type { BackupInfo } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { useNow } from '../lib/hooks'
import { formatBytes, formatDateTime, timeAgo } from '../lib/format'
import { Badge, Button, Card, EmptyState, IconButton, Input, ProgressBar, Segmented, Select, Toggle } from '../components/ui'
import { t } from '@shared/i18n'
import { DriveCopies, useDriveConnected } from './DriveCopies'

function countdown(ms: number): string {
  if (ms <= 0) return t("сейчас")
  const s = Math.ceil(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export function BackupsTab({ serverId }: { serverId: string }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  const status = useApp((s) => s.backupStatus[serverId])
  const version = useApp((s) => s.backupsVersion)
  const confirm = useApp((s) => s.confirm)
  const toast = useApp((s) => s.toast)
  const now = useNow(1000)
  const [backups, setBackups] = useState<BackupInfo[] | null>(null)
  const [filter, setFilter] = useState<'all' | 'auto' | 'manual'>('all')
  const [comment, setComment] = useState('')
  const [creating, setCreating] = useState(false)
  const [areaOf, setAreaOf] = useState<BackupInfo | null>(null)
  const settings = server?.config.backup
  const drive = useDriveConnected()
  const running = server ? server.state.status !== 'offline' && server.state.status !== 'crashed' : false

  const load = async () => {
    const r = await run(() => api.backups.list(serverId))
    if (r) setBackups(r)
    const st = await api.backups.status(serverId)
    useApp.setState((s) => ({ backupStatus: { ...s.backupStatus, [serverId]: st } }))
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, version])

  const autos = useMemo(() => (backups ?? []).filter((b) => b.type === 'auto'), [backups])
  const manuals = useMemo(() => (backups ?? []).filter((b) => b.type === 'manual'), [backups])
  const list = filter === 'all' ? (backups ?? []) : filter === 'auto' ? autos : manuals

  const patch = (p: Partial<NonNullable<typeof settings>>) => void run(() => api.backups.updateSettings(serverId, p))

  const restore = async (b: BackupInfo) => {
    if (running) {
      toast('warning', t("Сначала остановите сервер"), t("Восстановление перезаписывает папки мира — сервер должен быть выключен."))
      return
    }
    const r = await confirm({
      title: t("Восстановить бэкап?"),
      message: t("{0} бэкап от {1}\n\nТекущие папки {2} будут заменены содержимым архива.", b.type === 'auto' ? t("Автоматический") : t("Ручной"), formatDateTime(b.createdAt), b.worlds.length ? b.worlds.join(', ') : t("сервера")),
      confirmLabel: t("Восстановить"),
      danger: true,
      checkbox: { label: t("Сначала сделать ручной снимок текущего состояния (рекомендуется)"), defaultChecked: true }
    })
    if (!r.ok) return
    await run(() => api.backups.restore(serverId, b.id, r.checked), t("Бэкап восстановлен"))
    void load()
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto">
      <div className="flex items-center gap-3 rounded-xl border border-line-soft bg-card px-4 py-2.5">
        <ArrowLeftRight className="size-4 text-brand" />
        <div className="flex-1 text-[12.5px]">
          <span className="font-semibold">{t("Перенос мира")}</span>
          <span className="text-ink-3"> — {t("загрузите свой одиночный мир на сервер или заберите мир сервера себе")}</span>
        </div>
        <Button size="sm" onClick={() => useApp.getState().openDialog({ kind: 'world', id: serverId })}>
          {t("Открыть")}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Card
          icon={<Timer className="size-4" />}
          title={t("Автоматические бэкапы")}
          subtitle={t("Каждые {0} мин · хранится не больше {1} (старые удаляются)", settings?.intervalMinutes ?? 15, settings?.maxAutoBackups ?? 5)}
          actions={
            <>
              {settings?.autoEnabled ? <Badge tone="green">{t("Активны")}</Badge> : <Badge tone="yellow">{t("Пауза")}</Badge>}
              <Button
                size="sm"
                icon={settings?.autoEnabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                onClick={() => patch({ autoEnabled: !settings?.autoEnabled })}
              >
                {settings?.autoEnabled ? t("Пауза") : t("Возобновить")}
              </Button>
            </>
          }
        >
          <div className="space-y-3 p-4">
            <div className="flex items-end justify-between">
              <div>
                <div className="text-[11.5px] text-ink-3">{t("Следующий автобэкап")}</div>
                <div className="text-[22px] font-semibold tabular-nums">
                  {!settings?.autoEnabled
                    ? '—'
                    : status?.nextAutoAt
                      ? settings.onlyWhenRunning && server?.state.status !== 'online'
                        ? t("ждёт запуска")
                        : countdown(status.nextAutoAt - now)
                      : '—'}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[11.5px] text-ink-3">{t("Хранится")}</div>
                <div className="text-[22px] font-semibold tabular-nums">
                  {autos.length}
                  <span className="text-[14px] text-ink-3"> / {settings?.maxAutoBackups ?? 5}</span>
                </div>
              </div>
            </div>
            {/* how much of the interval has passed until the next auto backup */}
            <ProgressBar
              value={
                settings?.autoEnabled && status?.nextAutoAt && !(settings.onlyWhenRunning && server?.state.status !== 'online')
                  ? Math.min(1, Math.max(0, 1 - (status.nextAutoAt - now) / (Math.max(1, settings.intervalMinutes) * 60_000)))
                  : 0
              }
              tone="blue"
            />
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12.5px] max-[1260px]:grid-cols-1">
              <label className="flex items-center justify-between gap-2">
                <span className="text-ink-2">{t("Интервал")}</span>
                <Select className="w-32" value={settings?.intervalMinutes ?? 15} onChange={(e) => patch({ intervalMinutes: Number(e.target.value) })}>
                  {[5, 10, 15, 30, 60, 120, 360].map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? t("{0} минут", m) : t("{0} ч", m / 60)}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex items-center justify-between gap-2">
                <span className="text-ink-2">{t("Лимит")}</span>
                <Select className="w-32" value={settings?.maxAutoBackups ?? 5} onChange={(e) => patch({ maxAutoBackups: Number(e.target.value) })}>
                  {[3, 5, 10, 20, 50].map((n) => (
                    <option key={n} value={n}>
                      {n} {t("шт.")}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex items-center justify-between gap-2">
                <span className="text-ink-2">{t("Содержимое")}</span>
                <Select className="w-32" value={settings?.scope ?? 'worlds'} onChange={(e) => patch({ scope: e.target.value as 'worlds' | 'full' })}>
                  <option value="worlds">{t("Только миры")}</option>
                  <option value="full">{t("Весь сервер")}</option>
                </Select>
              </label>
              <label className="flex items-center justify-between gap-2">
                <span className="text-ink-2">{t("Только когда запущен")}</span>
                <Toggle checked={settings?.onlyWhenRunning ?? true} onChange={(v) => patch({ onlyWhenRunning: v })} />
              </label>
            </div>
            <Button className="w-full" icon={<RefreshCw className="size-4" />} disabled={status?.running} onClick={() => void run(() => api.backups.runAutoNow(serverId), t("Автобэкап создан"))}>
              {t("Запустить автобэкап сейчас")}
            </Button>
          </div>
        </Card>

        <Card icon={<Hand className="size-4" />} title={t("Ручные бэкапы")} subtitle={t("Не участвуют в ротации и никогда не удаляются автоматически")}>
          <div className="flex h-full flex-col gap-3 p-4">
            <div className="flex items-end justify-between">
              <div>
                <div className="text-[11.5px] text-ink-3">{t("Ручных бэкапов")}</div>
                <div className="text-[22px] font-semibold tabular-nums">{manuals.length}</div>
              </div>
              <div className="text-right">
                <div className="text-[11.5px] text-ink-3">{t("Всего занято (авто + ручные)")}</div>
                <div className="text-[22px] font-semibold tabular-nums">{formatBytes(status?.totalSize ?? 0)}</div>
              </div>
            </div>
            <div className="flex gap-2">
              <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("Комментарий / тег (необязательно): перед обновлением до 1.21.4")} />
              <Button
                variant="primary"
                icon={<Plus className="size-4" />}
                loading={creating}
                disabled={status?.running}
                onClick={async () => {
                  setCreating(true)
                  const b = await run(() => api.backups.createManual(serverId, comment))
                  setCreating(false)
                  if (b) {
                    toast('success', t("Ручной бэкап создан"), `${b.fileName} · ${formatBytes(b.size)}`)
                    setComment('')
                    void load()
                  }
                }}
              >
                {t("Создать ручной бэкап")}
              </Button>
            </div>
            <div className="mt-auto flex items-start gap-2 rounded-lg border border-line-soft bg-card p-2.5 text-[11.5px] text-ink-3">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t("При работающем сервере бэкап «горячий»:")} <span className="font-mono text-ink-2">{t("save-off → save-all flush → архив → save-on")}</span>{t(". Авто- и ручные бэкапы лежат в разных папках (")}
                <span className="font-mono">auto/</span> {t("и")} <span className="font-mono">manual/</span>).
              </span>
            </div>
          </div>
        </Card>
      </div>

      {status?.running && (
        <div className="flex items-center gap-3 rounded-xl border border-info/25 bg-info/8 px-4 py-2.5 animate-fade-in">
          <Archive className="size-4 animate-pulse text-info" />
          <div className="w-64 text-[12.5px]">
            {status.runningType === 'auto' ? t("Автобэкап") : t("Ручной бэкап")}: {status.phase}
          </div>
          <ProgressBar value={status.progress ?? 0} tone="blue" className="flex-1" />
          <span className="w-10 text-right text-[12px] tabular-nums">{Math.round((status.progress ?? 0) * 100)}%</span>
        </div>
      )}
      {status?.lastError && !status.running && (
        <div className="rounded-xl border border-danger/25 bg-danger/8 px-4 py-2 text-[12px] text-danger-ink">{t("Последняя ошибка бэкапа:")} {status.lastError}</div>
      )}

      <Card
        className="min-h-[260px] flex-1"
        icon={<Archive className="size-4" />}
        title={t("Архивы")}
        subtitle={status?.lastAutoAt ? t("Последний автобэкап: {0}", timeAgo(status.lastAutoAt, now)) : t("Автобэкапов ещё не было")}
        actions={
          <>
            <Segmented
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: t("Все"), count: backups?.length ?? 0 },
                { value: 'auto', label: 'Auto', count: autos.length },
                { value: 'manual', label: 'Manual', count: manuals.length }
              ]}
            />
            <IconButton title={t("Обновить")} onClick={() => void load()}>
              <RefreshCw className="size-4" />
            </IconButton>
          </>
        }
      >
        {list.length === 0 ? (
          <EmptyState icon={<Archive className="size-5" />} title={t("Бэкапов пока нет")} text={t("Создайте ручной бэкап или дождитесь автоматического.")} />
        ) : (
          <div className="h-full overflow-auto">
            <table className="w-full border-separate border-spacing-0 text-left text-[12.5px]">
              <thead className="sticky top-0 z-10 bg-raised text-[11px] tracking-wide text-ink-3 uppercase">
                <tr>
                  {[t("Тип"), t("Дата и время"), t("Комментарий"), t("Содержимое"), t("Размер"), ''].map((h, i) => (
                    <th key={i} className="border-b border-line px-3 py-2 font-semibold first:pl-4 last:sticky last:right-0 last:bg-raised">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.map((b) => (
                  <tr key={b.id} className="hover:bg-fg/[0.03]">
                    <td className="border-b border-line-soft px-3 py-2 pl-4">{b.type === 'auto' ? <Badge tone="blue">Auto</Badge> : <Badge tone="violet">Manual</Badge>}</td>
                    <td className="border-b border-line-soft px-3 py-2">
                      <div className="flex items-center gap-1.5 tabular-nums">
                        <Clock className="size-3.5 text-ink-3" />
                        {formatDateTime(b.createdAt)}
                      </div>
                      <div className="text-[11px] text-ink-3">{timeAgo(b.createdAt, now)}</div>
                    </td>
                    <td className="max-w-[260px] truncate border-b border-line-soft px-3 py-2 text-ink-2" title={b.comment}>
                      {b.warning && (
                        <span title={b.warning} className="mr-1.5">
                          <Badge tone="yellow">{t("неполный")}</Badge>
                        </span>
                      )}
                      {b.comment || <span className="text-ink-3">—</span>}
                    </td>
                    <td className="border-b border-line-soft px-3 py-2 text-[11.5px] text-ink-2">
                      {b.scope === 'full' ? t("Весь сервер") : b.worlds.join(', ') || t("Миры")}
                      {b.serverVersion && <span className="ml-1 text-ink-3">· {b.serverVersion}</span>}
                    </td>
                    <td className="border-b border-line-soft px-3 py-2 tabular-nums">{formatBytes(b.size)}</td>
                    <td className="sticky right-0 border-b border-line-soft bg-panel px-3 py-2">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" icon={<ArchiveRestore className="size-3.5" />} onClick={() => void restore(b)}>
                          {t("Восстановить")}
                        </Button>
                        <IconButton title={t("Откатить только участок мира")} className="size-7" onClick={() => setAreaOf(b)}>
                          <MapIcon className="size-3.5" />
                        </IconButton>
                        {drive && (
                          <IconButton title={t("На Google Drive")} className="size-7" onClick={() => void run(() => api.drive.upload(serverId, b.id), t("Бэкап скопирован в Google Drive"))}>
                            <HardDriveUpload className="size-3.5" />
                          </IconButton>
                        )}
                        <IconButton title={t("Открыть в проводнике")} className="size-7" onClick={() => void run(() => api.backups.reveal(serverId, b.id))}>
                          <FolderOpen className="size-3.5" />
                        </IconButton>
                        <IconButton
                          title={t("Удалить")}
                          className="size-7 hover:text-danger-ink"
                          onClick={async () => {
                            const r = await confirm({ title: t("Удалить бэкап?"), message: t("{0} ({1}) будет удалён навсегда.", b.fileName, formatBytes(b.size)), danger: true, confirmLabel: t("Удалить") })
                            if (r.ok) {
                              await run(() => api.backups.remove(serverId, b.id), t("Бэкап удалён"))
                              void load()
                            }
                          }}
                        >
                          <Trash2 className="size-3.5" />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <DriveCopies serverId={serverId} now={now} version={version} />
      {areaOf && <AreaRollbackDialog serverId={serverId} backup={areaOf} onClose={() => setAreaOf(null)} />}
    </div>
  )
}
