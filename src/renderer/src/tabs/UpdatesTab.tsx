// Update Center: core build, mods, plugins, server tools and Geyser/Floodgate in one place — what is newer
// (from the official sources only), compatibility, dependencies, pinning, one safe transaction for the chosen
// updates, and the history with a rollback of the program files. The work happens in the main process.
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, CopyPlus, History, Lock, LockOpen, RefreshCw, RotateCcw, ShieldCheck, ShieldQuestion, Sparkles } from 'lucide-react'
import type { UpdateCategory, UpdateCenterStatus, UpdateHistoryEntry, UpdateItem } from '@shared/types'
import { api, errorMessage } from '../api'
import { run, useApp } from '../store'
import { formatDateTime, timeAgo } from '../lib/format'
import { useNow } from '../lib/hooks'
import { Badge, Button, Card, EmptyState, Spinner, cx } from '../components/ui'
import { StepRow } from '../dialogs/AddServerDialog'
import { MigrationDialog } from '../dialogs/MigrationDialog'
import { t } from '@shared/i18n'
import { useCan } from '../access'

const CATEGORIES: { id: UpdateCategory; title: () => string }[] = [
  { id: 'core', title: () => t("Ядро Minecraft") },
  { id: 'mods', title: () => t("Моды") },
  { id: 'plugins', title: () => t("Плагины") },
  { id: 'tools', title: () => t("Инструменты сервера") },
  { id: 'bedrock', title: () => t("Bedrock (Geyser / Floodgate)") }
]

const STATUS: Record<UpdateItem['status'], { tone: 'green' | 'blue' | 'yellow' | 'gray'; label: () => string }> = {
  update: { tone: 'blue', label: () => t("есть обновление") },
  latest: { tone: 'green', label: () => t("актуально") },
  manual: { tone: 'yellow', label: () => t("через копию") },
  unknown: { tone: 'gray', label: () => t("не проверяется") }
}

function ItemRow({ item, selected, onSelect, onPin }: { item: UpdateItem; selected: boolean; onSelect: (v: boolean) => void; onPin: () => void }) {
  const selectable = item.status === 'update' && !item.pinned && item.missingDependencies.length === 0
  return (
    <div className="flex items-start gap-3 border-b border-line-soft px-3 py-2.5 last:border-0">
      <input type="checkbox" className="mt-1 size-4 accent-brand" disabled={!selectable} checked={selected && selectable} onChange={(e) => onSelect(e.target.checked)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{item.name}</span>
          <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label()}</Badge>
          {item.pinned && <Badge tone="violet">{t("закреплено")}</Badge>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-2">
          <span className="font-mono">{item.currentVersion ?? '—'}</span>
          {item.availableVersion && item.status !== 'latest' && (
            <>
              <ArrowRight className="size-3 text-ink-3" />
              <span className="font-mono text-ink">{item.availableVersion}</span>
            </>
          )}
          <span className="text-ink-3">· {item.source}</span>
          <span className="text-ink-3">· {item.compatibility}</span>
          {item.status === 'update' && (
            <span className={cx('flex items-center gap-0.5', item.checksum ? 'text-brand' : 'text-warn')} title={item.checksum ? t("Источник публикует контрольную сумму — файл будет проверен") : t("Источник не публикует контрольную сумму")}>
              {item.checksum ? <ShieldCheck className="size-3" /> : <ShieldQuestion className="size-3" />}
              {item.checksum ? item.checksum.toUpperCase() : t("без контрольной суммы")}
            </span>
          )}
        </div>
        {item.missingDependencies.length > 0 && (
          <div className="mt-1 text-[11.5px] text-warn">{t("Нужны зависимости, которых нет на сервере: {0}", item.missingDependencies.join(', '))}</div>
        )}
        {item.warnings.map((w) => (
          <div key={w} className="mt-0.5 flex items-start gap-1 text-[11.5px] text-ink-3">
            <AlertTriangle className="mt-0.5 size-3 shrink-0 text-warn" />
            {w}
          </div>
        ))}
      </div>
      <button
        className={cx('rounded-md p-1.5 hover:bg-elevated', item.pinned ? 'text-violet-ink' : 'text-ink-3 hover:text-ink')}
        title={item.pinned ? t("Снять закрепление") : t("Закрепить текущую версию: не предлагать обновления")}
        onClick={onPin}
      >
        {item.pinned ? <Lock className="size-4" /> : <LockOpen className="size-4" />}
      </button>
    </div>
  )
}

function HistoryRow({ h, onRollback, onWorld }: { h: UpdateHistoryEntry; onRollback: () => void; onWorld: () => void }) {
  const tone = h.result === 'ok' ? 'green' : h.result === 'rolled-back' ? 'yellow' : 'red'
  const label = h.kind === 'rollback' ? t("откат") : h.result === 'ok' ? t("обновлено") : h.result === 'rolled-back' ? t("не прошло проверку, возвращено") : t("ошибка")
  return (
    <div className="border-b border-line-soft px-3 py-2.5 text-[12px] last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">{formatDateTime(h.at)}</span>
        <Badge tone={tone}>{label}</Badge>
        <span className="ml-auto flex gap-1.5">
          {h.backupId && (
            <Button size="sm" variant="ghost" onClick={onWorld}>
              {t("Бэкап мира")}
            </Button>
          )}
          {h.canRollback && h.kind === 'update' && h.result === 'ok' && (
            <Button size="sm" icon={<RotateCcw className="size-3.5" />} onClick={onRollback}>
              {t("Откатить")}
            </Button>
          )}
        </span>
      </div>
      <ul className="mt-1 space-y-0.5 text-ink-2">
        {h.items.map((i) => (
          <li key={i.key}>
            {i.name}: <span className="font-mono">{i.from ?? '—'}</span> → <span className="font-mono">{i.to ?? '—'}</span>
            <span className="ml-1.5 text-ink-3">{i.verified === 'none' ? t("(без контрольной суммы)") : t("(проверено {0})", i.verified.toUpperCase())}</span>
          </li>
        ))}
      </ul>
      {h.message && <div className="mt-1 text-[11.5px] text-ink-3">{h.message}</div>}
    </div>
  )
}

/** An interrupted update could not be undone: the server stays stopped until the owner has checked its files. */
function RecoveryBlock({ serverId, reason, onCleared }: { serverId: string; reason: string; onCleared: () => void }) {
  const confirm = useApp((s) => s.confirm)
  const canClear = useCan('app.settings')
  const [busy, setBusy] = useState(false)
  return (
    <Card className="shrink-0 border-danger/50 bg-danger/5 p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger-ink" />
        <div className="min-w-0 flex-1 text-[12.5px]">
          <div className="text-[14px] font-semibold">{t("Запуск заблокирован: обновление не удалось откатить")}</div>
          <div className="mt-1 text-ink-2">{t("Обновление было прервано (сбой, выключение), и вернуть прежние файлы автоматически не получилось. Чтобы не запустить сервер с наполовину заменёнными файлами, BlockPilot его не запускает.")}</div>
          <div className="mt-1.5 rounded-md bg-black/20 px-2 py-1 font-mono text-[11.5px] text-ink-3">{reason}</div>
          <div className="mt-1.5 text-ink-2">{t("Проверьте ядро и папки mods / plugins (или восстановите бэкап, сделанный перед обновлением), затем разрешите запуск.")}</div>
          {canClear ? (
            <Button
              className="mt-2.5"
              size="sm"
              variant="danger"
              loading={busy}
              icon={<ShieldCheck className="size-3.5" />}
              onClick={async () => {
                const r = await confirm({ title: t("Разрешить запуск?"), message: t("Сделайте это, только если файлы сервера в порядке. Журнал прерванного обновления будет сохранён рядом для справки."), confirmLabel: t("Файлы проверены, разрешить"), danger: true })
                if (!r.ok) return
                setBusy(true)
                try {
                  await api.updates.clearRecovery(serverId)
                  useApp.getState().toast('success', t("Запуск снова разрешён"))
                  onCleared()
                } catch (e) {
                  useApp.getState().toast('error', t("Не получилось"), errorMessage(e))
                } finally {
                  setBusy(false)
                }
              }}
            >
              {t("Я проверил файлы — разрешить запуск")}
            </Button>
          ) : (
            <div className="mt-2 text-ink-3">{t("Разрешить запуск может только владелец панели.")}</div>
          )}
        </div>
      </div>
    </Card>
  )
}

export function UpdatesTab({ serverId }: { serverId: string }) {
  const [migrating, setMigrating] = useState(false)
  const migratable = useApp((s) => ['vanilla', 'paper', 'purpur', 'fabric', 'forge', 'neoforge'].includes(s.servers.find((x) => x.config.id === serverId)?.config.type ?? ''))
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  const progressMap = useApp((s) => s.progress)
  const confirm = useApp((s) => s.confirm)
  const toast = useApp((s) => s.toast)
  const now = useNow(30_000)
  const [status, setStatus] = useState<UpdateCenterStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [taskId, setTaskId] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => void (alive.current = false), [])
  const progress = taskId ? progressMap[taskId] : undefined
  const working = !!taskId && !progress?.done

  const load = async () => {
    const st = await api.updates.status(serverId).catch(() => null)
    if (alive.current && st) setStatus(st)
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId])

  const check = async () => {
    setChecking(true)
    try {
      const c = await api.updates.check(serverId)
      if (!alive.current) return
      setStatus((s) => ({ history: s?.history ?? [], busy: false, ...s, check: c }))
      setSelected(new Set())
      const n = c.items.filter((i) => i.auto).length
      toast(n ? 'info' : 'success', n ? t("Найдено обновлений: {0}", n) : t("Всё актуально"), c.errors.length ? t("Не ответили: {0}", c.errors.map((e) => e.source).join(', ')) : undefined)
    } catch (e) {
      toast('error', t("Не удалось проверить обновления"), errorMessage(e))
    } finally {
      if (alive.current) setChecking(false)
    }
  }

  const items = status?.check?.items ?? []
  const autoKeys = useMemo(() => items.filter((i) => i.auto).map((i) => i.key), [items])

  const apply = async (keys: string[]) => {
    if (!keys.length) return
    const names = items.filter((i) => keys.includes(i.key)).map((i) => `${i.name} ${i.currentVersion ?? ''} → ${i.availableVersion ?? ''}`)
    const r = await confirm({
      title: t("Обновить {0}?", keys.length === 1 ? names[0].split(' ')[0] : t("компонентов: {0}", keys.length)),
      message:
        names.join('\n') +
        '\n\n' +
        t("Порядок: бэкап мира → загрузка и проверка файлов → остановка сервера → замена → запуск и проверка. Если сервер с обновлениями не запустится, прежние версии вернутся сами."),
      confirmLabel: t("Обновить")
    })
    if (!r.ok) return
    const tid = `upd-${Date.now()}`
    setTaskId(tid)
    try {
      await api.updates.apply(serverId, keys, tid)
      toast('success', t("Обновление установлено"), t("Сервер запустился с новыми версиями"))
    } catch (e) {
      toast('error', t("Обновление не применено"), errorMessage(e))
    }
    setSelected(new Set())
    await load()
  }

  const rollback = async (h: UpdateHistoryEntry) => {
    const r = await confirm({
      title: t("Откатить обновление от {0}?", formatDateTime(h.at)),
      message: t("Вернутся прежние файлы: {0}. Мир не меняется — если новая версия уже его пересохранила, старая может его не открыть; тогда восстановите бэкап мира, сделанный перед обновлением (прогресс после него пропадёт).", h.items.map((i) => i.name).join(', ')),
      confirmLabel: t("Откатить"),
      danger: true
    })
    if (!r.ok) return
    const tid = `rb-${Date.now()}`
    setTaskId(tid)
    await run(() => api.updates.rollback(serverId, h.id, tid), t("Прежние версии возвращены"))
    await load()
  }

  const pin = async (item: UpdateItem) => {
    const pins = await run(() => api.updates.setPinned(serverId, item.key, !item.pinned))
    if (!pins) return
    setStatus((s) =>
      s?.check ? { ...s, check: { ...s.check, items: s.check.items.map((i) => (i.key === item.key ? { ...i, pinned: !item.pinned, auto: i.status === 'update' && item.pinned && i.missingDependencies.length === 0 } : i)) } } : s
    )
    setSelected((sel) => {
      const n = new Set(sel)
      n.delete(item.key)
      return n
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto pr-1">
      {status?.recoveryRequired && <RecoveryBlock serverId={serverId} reason={status.recoveryRequired} onCleared={load} />}
      {migrating && <MigrationDialog serverId={serverId} onClose={() => setMigrating(false)} />}
      {migratable && (
        <div className="flex shrink-0 items-center gap-3 rounded-xl border border-line-soft bg-card px-4 py-2.5">
          <ArrowRight className="size-4 text-brand" />
          <div className="flex-1 text-[12.5px]">
            <span className="font-semibold">{t("Сменить версию Minecraft")}</span>
            <span className="text-ink-3"> — {t("на новую версию в один клик: бэкап, моды под версию, тестовый запуск и откат, если не взлетит")}</span>
          </div>
          <Button size="sm" disabled={working} onClick={() => setMigrating(true)}>
            {t("Выбрать версию")}
          </Button>
        </div>
      )}
      <Card className="shrink-0 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{t("Центр обновлений")}</div>
            <div className="text-[12px] text-ink-3">
              {status?.check ? t("Проверено {0}", timeAgo(status.check.checkedAt, now)) : t("Ядро, моды, плагины, инструменты и Bedrock — с официальных источников, с бэкапом и откатом.")}
            </div>
          </div>
          <Button icon={<RefreshCw className={cx('size-4', checking && 'animate-spin')} />} disabled={checking || working} onClick={() => void check()}>
            {t("Проверить обновления")}
          </Button>
          <Button disabled={!selected.size || working} onClick={() => void apply([...selected])}>
            {t("Обновить выбранные ({0})", selected.size)}
          </Button>
          <Button variant="primary" icon={<Sparkles className="size-4" />} disabled={!autoKeys.length || working} onClick={() => void apply(autoKeys)}>
            {t("Обновить всё совместимое ({0})", autoKeys.length)}
          </Button>
        </div>
        {status?.check?.errors.map((e) => (
          <div key={e.source} className="mt-2 flex items-start gap-1.5 text-[12px] text-warn">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            {t("{0} не ответил: {1}. Эти компоненты не проверены — это не значит, что они актуальны.", e.source, e.message)}
          </div>
        ))}
        {items.some((i) => i.status === 'manual') && (
          <div className="mt-2 flex items-center gap-2 text-[12px] text-ink-3">
            {t("Обновления «через копию» меняют версию Minecraft или загрузчик — сначала проверьте их на копии сервера.")}
            <Button size="sm" icon={<CopyPlus className="size-3.5" />} onClick={() => useApp.getState().openDialog({ kind: 'clone', id: serverId })}>
              {t("Создать тестовую копию")}
            </Button>
          </div>
        )}
      </Card>

      {taskId && progress && (
        <Card className="shrink-0 p-4">
          {(progress.steps ?? []).map((s, i) => (
            <StepRow
              key={s}
              title={s}
              state={progress.error && i === (progress.step ?? 0) ? 'error' : i < (progress.step ?? 0) || (progress.done && !progress.error) ? 'done' : i === (progress.step ?? 0) && !progress.done ? 'active' : 'pending'}
              phase={i === (progress.step ?? 0) ? (progress.error ?? progress.phase) : undefined}
              progress={i === (progress.step ?? 0) ? progress.progress : undefined}
            />
          ))}
          {progress.error && <div className="mt-1 text-[12px] text-danger-ink">{progress.error}</div>}
        </Card>
      )}

      {!status ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : !status.check ? (
        <EmptyState icon={<RefreshCw className="size-6" />} title={t("Обновления ещё не проверялись")} text={t("Нажмите «Проверить обновления»: BlockPilot спросит PaperMC, PurpurMC, Modrinth и GeyserMC о новых совместимых версиях.")} />
      ) : (
        CATEGORIES.map((c) => {
          const list = items.filter((i) => i.category === c.id)
          if (!list.length) return null
          return (
            <Card key={c.id} className="shrink-0 overflow-hidden p-0">
              <div className="flex items-center justify-between border-b border-line-soft px-3 py-2 text-[12.5px] font-semibold">
                {c.title()}
                <span className="text-[11.5px] font-normal text-ink-3">{t("обновлений: {0}", list.filter((i) => i.status === 'update').length)}</span>
              </div>
              {list.map((i) => (
                <ItemRow
                  key={i.key}
                  item={i}
                  selected={selected.has(i.key)}
                  onSelect={(v) =>
                    setSelected((sel) => {
                      const n = new Set(sel)
                      if (v) n.add(i.key)
                      else n.delete(i.key)
                      return n
                    })
                  }
                  onPin={() => void pin(i)}
                />
              ))}
            </Card>
          )
        })
      )}

      <Card className="shrink-0 overflow-hidden p-0">
        <button className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[12.5px] font-semibold hover:bg-fg/[0.02]" onClick={() => setShowHistory(!showHistory)}>
          <History className="size-4 text-ink-3" />
          {t("История обновлений ({0})", status?.history.length ?? 0)}
        </button>
        {showHistory &&
          (status?.history.length ? (
            status.history.map((h) => (
              <HistoryRow
                key={h.id}
                h={h}
                onRollback={() => void rollback(h)}
                onWorld={() => {
                  toast('info', t("Бэкап мира перед обновлением"), t("Восстановление мира — отдельный шаг: игровой прогресс после бэкапа пропадёт."))
                  useApp.getState().setTab('backups')
                }}
              />
            ))
          ) : (
            <div className="px-3 pb-3 text-[12px] text-ink-3">{t("Обновлений ещё не было")}</div>
          ))}
      </Card>
      {server?.state.status === 'online' && <div className="text-[11.5px] text-ink-3">{t("Сервер запущен: на время замены файлов он будет корректно остановлен и запущен снова.")}</div>}
    </div>
  )
}
