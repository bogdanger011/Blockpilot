// Player rollback in the player drawer: pick a backup, see what the player lost since then (free),
// return the chosen parts to this player only (subscription), undo the last rollback.
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, History, Undo2 } from 'lucide-react'
import type { BackupInfo, ItemTimeline, RollbackPart, RollbackPreview, RollbackUndo } from '@shared/types'
import { dimensionLabel } from '@shared/minecraft'
import { api } from '../api'
import { run, useApp } from '../store'
import { formatDateTime } from '../lib/format'
import { Badge, Button, Select, Spinner } from '../components/ui'
import { IconsContext, Slot } from './InventoryView'
import { PlusLock, usePlus } from '../components/PlusLock'
import { clsx } from 'clsx'
import { t } from '@shared/i18n'

const PARTS: { id: RollbackPart; label: () => string }[] = [
  { id: 'inventory', label: () => t("Инвентарь и броня") },
  { id: 'ender', label: () => t("Эндер-сундук") },
  { id: 'xp', label: () => t("Опыт и уровень") },
  { id: 'position', label: () => t("Место в мире") }
]

export function RollbackPanel({ serverId, player }: { serverId: string; player: string }) {
  const cloud = useApp((s) => s.cloud)
  const toast = useApp((s) => s.toast)
  const confirm = useApp((s) => s.confirm)
  const [backups, setBackups] = useState<BackupInfo[] | null>(null)
  const [backupId, setBackupId] = useState('')
  const [preview, setPreview] = useState<RollbackPreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [loading, setLoading] = useState(false)
  const [parts, setParts] = useState<RollbackPart[]>(['inventory', 'ender'])
  const [busy, setBusy] = useState(false)
  const [undos, setUndos] = useState<RollbackUndo[]>([])
  const [icons, setIcons] = useState<Record<string, string | null>>({})

  const unlocked = usePlus()
  const lastUndo = undos.find((u) => u.player.toLowerCase() === player.toLowerCase())

  useEffect(() => {
    void api.backups.list(serverId).then((list) => {
      setBackups(list)
      setBackupId((cur) => cur || list[0]?.id || '')
    }, () => setBackups([]))
    void api.players.rollbackUndoList(serverId).then(setUndos, () => undefined)
  }, [serverId])

  const loadPreview = async (id: string) => {
    if (!id) return
    setLoading(true)
    setPreviewError('')
    try {
      setPreview(await api.players.rollbackPreview(serverId, player, id))
    } catch (err) {
      setPreview(null)
      setPreviewError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (backupId) void loadPreview(backupId)
  }, [backupId])

  const lost = useMemo(() => (preview?.missing ?? []).slice(0, 18), [preview])
  useEffect(() => {
    if (!lost.length) return
    let alive = true
    api.players.itemIcons(serverId, lost.map((i) => (i.id.includes(':') ? i.id : `minecraft:${i.id}`))).then((r) => alive && setIcons(r), () => undefined)
    return () => {
      alive = false
    }
  }, [serverId, lost])

  const apply = async () => {
    if (!preview) return
    const ok = await confirm({
      title: t("Вернуть {0} состояние из бэкапа?", player),
      message:
        t("Выбранное ({0}) станет таким, как в бэкапе от {1}. Остальное у игрока и весь мир не изменятся. Текущее состояние сохранится в копию, откат можно отменить.", parts.map((p) => PARTS.find((x) => x.id === p)!.label()).join(', '), formatDateTime(preview.backupAt)) +
        (preview.online ? '\n\n' + t("{0} сейчас в игре: его кикнет на пару секунд, иначе сервер перезапишет откат при выходе.", player) : ''),
      confirmLabel: t("Вернуть")
    })
    if (!ok.ok) return
    setBusy(true)
    const r = await run(() => api.players.rollback(serverId, player, preview.backupId, parts))
    setBusy(false)
    if (!r) return
    toast('success', r.kicked ? t("Готово: {0} может заходить", player) : t("Готово: вещи вернутся при следующем входе {0}", player))
    setUndos(await api.players.rollbackUndoList(serverId).catch(() => undos))
    void loadPreview(preview.backupId)
  }

  const undo = async (u: RollbackUndo) => {
    if (!(await confirm({ title: t("Отменить откат?"), message: t("Файл игрока {0} станет таким, каким был перед откатом в {1}.", u.player, formatDateTime(u.createdAt)), confirmLabel: t("Отменить откат") })).ok) return
    setBusy(true)
    const r = await run(() => api.players.rollbackUndo(serverId, u.id), t("Откат отменён"))
    setBusy(false)
    if (!r) return
    setUndos(await api.players.rollbackUndoList(serverId).catch(() => undos))
    if (backupId) void loadPreview(backupId)
  }

  if (backups && !backups.length)
    return <p className="text-[12px] text-ink-3">{t("Бэкапов этого сервера пока нет. Откат берёт вещи игрока из бэкапа — включите автобэкапы во вкладке «Бэкапы».")}</p>

  return (
    <div className="flex flex-col gap-3">
      <Select value={backupId} onChange={(e) => setBackupId(e.target.value)} disabled={!backups}>
        {(backups ?? []).map((b) => (
          <option key={b.id} value={b.id}>
            {(b.type === 'auto' ? t("Авто") : t("Ручной")) + ' · ' + formatDateTime(b.createdAt) + (b.comment ? ` · ${b.comment}` : '')}
          </option>
        ))}
      </Select>

      {loading || !backups ? (
        <div className="flex items-center gap-2 text-[12px] text-ink-3">
          <Spinner className="size-3.5" /> {t("Читаю бэкап…")}
        </div>
      ) : previewError ? (
        <p className="text-[12px] text-ink-3">{previewError}</p>
      ) : preview ? (
        <>
          {lost.length ? (
            <div>
              <div className="mb-1.5 text-[11.5px] text-ink-2">{t("Было в бэкапе, а сейчас нет:")}</div>
              <IconsContext.Provider value={icons}>
                <div className="grid grid-cols-9 gap-1">
                  {lost.map((i) => (
                    <div key={i.id} className="rounded-md ring-1 ring-danger/50">
                      <Slot item={{ slot: -1, id: i.id, count: i.count }} />
                    </div>
                  ))}
                </div>
              </IconsContext.Provider>
              {preview.missing.length > lost.length && <div className="mt-1 text-[11px] text-ink-3">{t("…и ещё {0}", preview.missing.length - lost.length)}</div>}
            </div>
          ) : (
            <p className="text-[12px] text-ink-3">{t("По вещам ничего не потеряно с этого бэкапа.")}</p>
          )}
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11.5px] text-ink-3">
            <span>
              {t("Уровень тогда / сейчас:")} <b className="text-ink-2">{preview.then.xpLevel ?? 0}</b> / <b className="text-ink-2">{preview.now.xpLevel ?? 0}</b>
            </span>
            {preview.then.pos && (
              <span className="truncate">
                {t("Место тогда:")} <b className="text-ink-2">{dimensionLabel(preview.then.pos.dimension)} {preview.then.pos.x} {preview.then.pos.y} {preview.then.pos.z}</b>
              </span>
            )}
          </div>

          {!preview.compatible ? (
            <p className="rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-[12px] text-warn-ink">{preview.message}</p>
          ) : unlocked ? (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                {PARTS.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-[12.5px]">
                    <input
                      type="checkbox"
                      checked={parts.includes(p.id)}
                      onChange={(e) => setParts((cur) => (e.target.checked ? [...cur, p.id] : cur.filter((x) => x !== p.id)))}
                    />
                    {p.label()}
                  </label>
                ))}
              </div>
              {preview.online && <p className="text-[11.5px] text-ink-3">{t("{0} в игре: его кикнет на пару секунд.", player)}</p>}
              <div className="flex items-center gap-2">
                <Button variant="primary" icon={<History className="size-3.5" />} loading={busy} disabled={!parts.length} onClick={() => void apply()}>
                  {t("Вернуть {0}", player)}
                </Button>
                {cloud?.enabled && cloud.rollbackUntil && <Badge tone="green">{t("подписка до {0}", formatDateTime(cloud.rollbackUntil).split(',')[0])}</Badge>}
              </div>
            </>
          ) : (
            <PlusLock title={t("Вернуть вещи можно по подписке")} />
          )}
        </>
      ) : null}

      <TimelineBlock serverId={serverId} player={player} unlocked={unlocked} onPick={(id) => setBackupId(id)} />

      {lastUndo && (
        <div className="flex items-center justify-between gap-2 border-t border-line pt-2 text-[11.5px] text-ink-3">
          <span>{t("Последний откат: {0}", formatDateTime(lastUndo.createdAt))}</span>
          <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" />} loading={busy} onClick={() => void undo(lastUndo)}>
            {t("Отменить")}
          </Button>
        </div>
      )}
    </div>
  )
}

const ago = (ts: number) => formatDateTime(ts)

/** "Where did the items go": the player's items over the backups, the worst loss marked. */
function TimelineBlock({ serverId, player, unlocked, onPick }: { serverId: string; player: string; unlocked: boolean; onPick: (backupId: string) => void }) {
  const [open, setOpen] = useState(false)
  const [tl, setTl] = useState<ItemTimeline | null>(null)
  const [loading, setLoading] = useState(false)
  const [icons, setIcons] = useState<Record<string, string | null>>({})

  const load = async () => {
    setLoading(true)
    const r = await run(() => api.players.rollbackTimeline(serverId, player))
    setLoading(false)
    if (!r) return
    setTl(r)
    const ids = [...new Set(r.points.flatMap((p) => [...p.lost, ...p.gained].map((i) => (i.id.includes(':') ? i.id : `minecraft:${i.id}`))))]
    if (ids.length) api.players.itemIcons(serverId, ids.slice(0, 200)).then(setIcons, () => undefined)
  }

  return (
    <div className="border-t border-line pt-2">
      <button
        className="flex w-full items-center gap-1.5 text-left text-[12px] font-medium text-ink-2 hover:text-ink"
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next && unlocked && !tl) void load()
        }}
      >
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {t("Где пропали вещи: история по бэкапам")}
      </button>
      {open && (
        <div className="mt-2">
          {!unlocked ? (
            <PlusLock title={t("История вещей — в подписке")} />
          ) : loading || !tl ? (
            <div className="flex items-center gap-2 text-[12px] text-ink-3">
              <Spinner className="size-3.5" /> {t("Читаю бэкапы…")}
            </div>
          ) : (
            <IconsContext.Provider value={icons}>
              <ol className="flex flex-col">
                {tl.points.map((p, i) => {
                  const worst = !!tl.suggestedBackupId && tl.points[i + 1]?.backupId === tl.suggestedBackupId
                  const before = tl.points[i + 1]
                  return (
                    <li key={p.backupId ?? 'now'} className={clsx('flex flex-col gap-1 border-l-2 py-1.5 pl-3', worst ? 'border-danger' : 'border-line')}>
                      <div className="flex items-center justify-between gap-2 text-[11.5px]">
                        <span className={clsx('font-medium', worst ? 'text-danger-ink' : 'text-ink-2')}>
                          {p.backupId ? ago(p.at) : t("Сейчас")}
                          {p.xpLevel !== undefined && <span className="ml-2 font-normal text-ink-3">{t("ур. {0}", p.xpLevel)}</span>}
                        </span>
                        {worst && before?.backupId && (
                          <Button size="sm" variant="danger" onClick={() => onPick(before.backupId!)}>
                            {t("Взять бэкап до этого")}
                          </Button>
                        )}
                      </div>
                      {!p.found ? (
                        <span className="text-[11px] text-ink-3">{t("Игрока в этом бэкапе нет")}</span>
                      ) : p.lost.length || p.gained.length ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {p.lost.slice(0, 8).map((it) => (
                            <div key={`l-${it.id}`} className="w-10 rounded-md ring-1 ring-danger/50" title={t("Пропало: {0} ×{1}", it.id, it.count)}>
                              <Slot item={{ slot: -1, id: it.id, count: it.count }} />
                            </div>
                          ))}
                          {p.gained.length > 0 && <span className="ml-1 text-[11px] text-ink-3">{t("+ новых предметов: {0}", p.gained.length)}</span>}
                        </div>
                      ) : (
                        <span className="text-[11px] text-ink-3">{before ? t("Без изменений") : t("Самый старый бэкап")}</span>
                      )}
                    </li>
                  )
                })}
              </ol>
              {tl.suggestedBackupId && <p className="mt-1 text-[11px] text-ink-3">{t("Красным отмечен момент, когда пропало самое ценное.")}</p>}
            </IconsContext.Provider>
          )}
        </div>
      )}
    </div>
  )
}
