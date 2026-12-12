// «Создать копию»: an independent copy of a server — everything (world included) or a test copy with a new
// world. Shows what is copied, where to, how big it is and the free space before anything is written,
// then the copy's progress with a cancel button. The work is done in the main process (CraftCore.cloneServer).
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, CopyPlus, FolderOpen, Globe2, HardDrive, Minus, Square, Zap } from 'lucide-react'
import type { ClonePlan, CloneMode } from '@shared/types'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { formatBytes } from '../lib/format'
import { Button, Field, Input, Modal, Spinner, cx } from '../components/ui'
import { StepRow } from './AddServerDialog'
import { t } from '@shared/i18n'

const COPIED: Record<CloneMode, { yes: string[]; no: string[] }> = {
  full: {
    yes: [t("Мир и все измерения"), t("Данные игроков, достижения, статистика"), t("Моды, плагины, конфиги"), t("Ядро и библиотеки"), t("Операторы, белый список, баны")],
    no: [t("Логи и отчёты о сбоях"), t("Адрес туннеля, UPnP, ежедневный рестарт")]
  },
  fresh: {
    yes: [t("Ядро и библиотеки"), t("Моды и плагины"), t("Конфиги и server.properties"), t("Операторы, белый список, баны")],
    no: [t("Мир и данные игроков — новый мир создастся при первом запуске"), t("Логи, адрес туннеля, UPnP, ежедневный рестарт")]
  }
}

function ModeCard({ mode, active, onClick }: { mode: CloneMode; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx('flex-1 rounded-xl border p-3 text-left transition-colors', active ? 'border-brand/60 bg-brand/8' : 'border-line-soft bg-[#171a20] hover:border-line')}
    >
      <div className="flex items-center gap-2 text-[13px] font-semibold">
        {mode === 'full' ? <HardDrive className="size-4 text-brand" /> : <Globe2 className="size-4 text-info" />}
        {mode === 'full' ? t("Полная копия") : t("Тестовая копия с новым миром")}
      </div>
      <div className="mt-0.5 text-[11.5px] text-ink-3">{mode === 'full' ? t("Точная копия сервера вместе с миром") : t("Те же моды и настройки, но чистый мир")}</div>
      <ul className="mt-2 space-y-0.5 text-[11.5px]">
        {COPIED[mode].yes.map((x) => (
          <li key={x} className="flex items-start gap-1.5 text-ink-2">
            <Check className="mt-0.5 size-3 shrink-0 text-brand" />
            {x}
          </li>
        ))}
        {COPIED[mode].no.map((x) => (
          <li key={x} className="flex items-start gap-1.5 text-ink-3">
            <Minus className="mt-0.5 size-3 shrink-0" />
            {x}
          </li>
        ))}
      </ul>
    </button>
  )
}

export function CloneDialog({ id }: { id: string }) {
  const close = () => useApp.getState().openDialog(null)
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const progressMap = useApp((s) => s.progress)
  const [mode, setMode] = useState<CloneMode>('fresh')
  const [name, setName] = useState(() => t("{0} — тест", server?.config.name ?? ''))
  const [parent, setParent] = useState('')
  const [folder, setFolder] = useState('')
  const [whileRunning, setWhileRunning] = useState<'hot' | 'stop'>('hot')
  const [plan, setPlan] = useState<ClonePlan | null>(null)
  const [planError, setPlanError] = useState('')
  const [planning, setPlanning] = useState(false)
  const [taskId, setTaskId] = useState('')
  const [state, setState] = useState<'form' | 'copying' | 'error'>('form')
  const [error, setError] = useState('')
  const seq = useRef(0)
  const progress = taskId ? progressMap[taskId] : undefined

  // the plan follows the form (debounced); a slow answer for old inputs never replaces a newer one
  useEffect(() => {
    if (state !== 'form') return
    const my = ++seq.current
    setPlanning(true)
    const h = setTimeout(() => {
      api.servers
        .clonePlan(id, { mode, name, parentDirectory: parent || undefined, folderName: folder || undefined })
        .then((p) => {
          if (my !== seq.current) return
          setPlan(p)
          setPlanError('')
          if (!p.hotAvailable) setWhileRunning('stop')
        })
        .catch((e) => my === seq.current && setPlanError(errorMessage(e)))
        .finally(() => my === seq.current && setPlanning(false))
    }, 350)
    return () => clearTimeout(h)
  }, [id, mode, name, parent, folder, state])

  useEffect(() => {
    if (progress?.done && progress.error && state === 'copying') {
      setState('error')
      setError(progress.error)
    }
  }, [progress, state])

  const start = async () => {
    const tid = `clone-${Date.now()}`
    setTaskId(tid)
    setState('copying')
    setError('')
    try {
      const copy = await api.servers.clone(id, { mode, name: name.trim(), parentDirectory: parent || undefined, folderName: folder || undefined, whileRunning: plan?.running && mode === 'full' ? whileRunning : undefined }, tid)
      useApp.getState().select(copy.config.id)
      useApp.getState().toast('success', t("Копия создана"), t("{0} — независимая копия «{1}»", copy.config.name, server?.config.name ?? ''))
      close()
    } catch (e) {
      const msg = errorMessage(e).replace(/^\[[A-Z_]+\]\s*/, '')
      if (/\[LIMIT\]/.test(errorMessage(e))) useApp.getState().openDialog({ kind: 'limit' })
      setState('error')
      setError(msg)
    }
  }

  const steps = progress?.steps ?? [t("Проверка"), t("Сохранение мира"), t("Копирование файлов"), t("Настройка копии")]
  const cur = progress?.step ?? 0
  const blocked = !plan || !!plan.problem || planning || !name.trim() || (plan.running && mode === 'full' && whileRunning === 'hot' && !plan.hotAvailable)

  return (
    <Modal open onClose={close} width={720} icon={<CopyPlus className="size-4" />} title={t("Создать копию сервера")} subtitle={t("Оригинал: {0}", server?.config.name ?? '')}>
      {state !== 'form' ? (
        <div className="animate-fade-in">
          <div className="mb-3 text-[13px] font-semibold">{name}</div>
          {steps.map((s, i) => (
            <StepRow
              key={s}
              title={s}
              state={state === 'error' && i === cur ? 'error' : i < cur || (progress?.done && !progress.error) ? 'done' : i === cur ? 'active' : 'pending'}
              phase={state === 'error' && i === cur ? error : i === cur ? progress?.phase : undefined}
              progress={i === cur ? progress?.progress : undefined}
            />
          ))}
          {state === 'error' && (
            <div className="mt-1 flex items-start gap-2 rounded-xl border border-danger/25 bg-danger/8 p-3 text-[12.5px] text-[#fca5a5]">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 flex-1 break-words">
                {error || t("Копирование не удалось")}
                <div className="mt-1 text-[11.5px] text-ink-3">{t("Оригинал не тронут. Всё, что успело скопироваться, удалено.")}</div>
              </div>
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2 border-t border-line-soft pt-3">
            {state === 'error' ? (
              <Button onClick={() => setState('form')}>{t("Назад к настройкам")}</Button>
            ) : (
              <>
                <Button variant="ghost" onClick={close}>
                  {t("Скрыть окно")}
                </Button>
                <Button variant="danger" icon={<Square className="size-3.5" />} onClick={() => void api.servers.cancelClone(taskId)}>
                  {t("Отменить")}
                </Button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="flex gap-2.5">
            <ModeCard mode="full" active={mode === 'full'} onClick={() => setMode('full')} />
            <ModeCard mode="fresh" active={mode === 'fresh'} onClick={() => setMode('fresh')} />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <Field label={t("Название копии")}>
              <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t("Имя папки")} hint={t("Пусто — по названию")}>
              <Input value={folder} maxLength={120} placeholder={plan?.destination.split(/[\\/]/).pop()} onChange={(e) => setFolder(e.target.value.replace(/[\\/]/g, ''))} />
            </Field>
          </div>
          <Field label={t("Где создать")}>
            <div className="flex gap-2">
              <Input value={parent} placeholder={t("Папка серверов BlockPilot")} onChange={(e) => setParent(e.target.value)} className="font-mono text-[12px]" />
              <Button
                icon={<FolderOpen className="size-4" />}
                onClick={async () => {
                  const p = await api.app.selectDirectory(t("Где создать копию"))
                  if (p) setParent(p)
                }}
              >
                {t("Выбрать")}
              </Button>
            </div>
          </Field>

          {plan?.running && mode === 'full' && (
            <div className="rounded-xl border border-line-soft bg-[#171a20] p-3 text-[12px]">
              <div className="mb-1.5 font-semibold text-ink">{t("Сервер сейчас запущен")}</div>
              <label className={cx('flex items-start gap-2 py-1', !plan.hotAvailable && 'opacity-50')}>
                <input type="radio" className="mt-0.5 accent-[#22c55e]" disabled={!plan.hotAvailable} checked={whileRunning === 'hot'} onChange={() => setWhileRunning('hot')} />
                <span>
                  <span className="flex items-center gap-1 font-medium text-ink">
                    <Zap className="size-3.5 text-brand" /> {t("Копировать на ходу")}
                  </span>
                  <span className="text-ink-3">
                    {plan.hotAvailable ? t("Через RCON: автосохранение на время копирования выключается, мир сохраняется целиком, игроки ничего не заметят.") : t("Недоступно: RCON не подключён.")}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 py-1">
                <input type="radio" className="mt-0.5 accent-[#22c55e]" checked={whileRunning === 'stop'} onChange={() => setWhileRunning('stop')} />
                <span>
                  <span className="font-medium text-ink">{t("Остановить на время копирования")}</span>
                  <span className="block text-ink-3">{t("Сервер корректно остановится с сохранением мира и сам запустится, когда копия будет готова.")}</span>
                </span>
              </label>
            </div>
          )}

          <div className="rounded-xl border border-line-soft bg-[#14171c] p-3 text-[12px]">
            {!plan && !planError ? (
              <div className="flex items-center gap-2 text-ink-3">
                <Spinner /> {t("Считаю размер…")}
              </div>
            ) : planError ? (
              <div className="text-[#fca5a5]">{planError}</div>
            ) : plan ? (
              <div className="space-y-1">
                <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                  <span className="text-ink-3">{t("Папка копии")}</span>
                  <span className="truncate font-mono text-ink-2" title={plan.destination}>
                    {plan.destination}
                  </span>
                  <span className="text-ink-3">{t("Объём")}</span>
                  <span className="text-ink-2">
                    {formatBytes(plan.bytes)} · {t("файлов: {0}", plan.files)}
                    {planning && <Spinner className="ml-2 inline size-3" />}
                  </span>
                  <span className="text-ink-3">{t("Свободно на диске")}</span>
                  <span className={cx(plan.freeBytes !== undefined && plan.freeBytes < plan.needBytes ? 'text-[#fca5a5]' : 'text-ink-2')}>{plan.freeBytes === undefined ? t("неизвестно") : formatBytes(plan.freeBytes)}</span>
                  {plan.worlds.length > 0 && (
                    <>
                      <span className="text-ink-3">{t("Не копируются миры")}</span>
                      <span className="text-ink-2">{plan.worlds.join(', ')}</span>
                    </>
                  )}
                </div>
                {plan.warnings.map((w) => (
                  <div key={w} className="flex items-start gap-1.5 text-warn">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    {w}
                  </div>
                ))}
                {plan.problem && (
                  <div className="flex items-start gap-1.5 font-medium text-[#fca5a5]">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    {plan.problem.replace(/^\[[A-Z_]+\]\s*/, '')}
                  </div>
                )}
              </div>
            ) : null}
          </div>
          <div className="text-[11.5px] text-ink-3">{t("Копия получит свои порт, RCON-пароль и папку. Туннель, UPnP, ежедневный рестарт и автобэкапы у неё выключены — включите, если нужно. Оригинал не меняется.")}</div>

          <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
            <Button variant="ghost" onClick={close}>
              {t("Отмена")}
            </Button>
            <Button variant="primary" icon={<CopyPlus className="size-4" />} disabled={blocked} onClick={() => void start()}>
              {t("Создать копию")}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
