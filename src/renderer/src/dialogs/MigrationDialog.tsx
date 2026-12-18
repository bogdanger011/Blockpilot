// «Сменить версию Minecraft»: pick the version → see what happens to every mod and plugin → one click:
// backup → new core → mods for the new version → test start → kept, or everything put back.
import { useEffect, useState } from 'react'
import { ArrowRight, CircleCheck, CircleHelp, CircleX, RefreshCw, TriangleAlert } from 'lucide-react'
import type { CatalogType, CatalogVersion, MigrationPlan, MigrationResult } from '@shared/types'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { Button, Modal, Select, Spinner, cx } from '../components/ui'
import { StepRow } from './AddServerDialog'
import { t } from '@shared/i18n'

const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0

export function MigrationDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  const progressMap = useApp((s) => s.progress)
  const [versions, setVersions] = useState<CatalogVersion[] | null>(null)
  const [to, setTo] = useState('')
  const [plan, setPlan] = useState<MigrationPlan | null>(null)
  const [planning, setPlanning] = useState(false)
  const [planError, setPlanError] = useState('')
  const [disableMissing, setDisableMissing] = useState(true)
  const [taskId, setTaskId] = useState('')
  const [result, setResult] = useState<MigrationResult | null>(null)
  const [error, setError] = useState('')
  const progress = taskId ? progressMap[taskId] : undefined
  const from = server?.config.version ?? ''
  const type = server?.config.type as CatalogType | undefined

  useEffect(() => {
    if (!type) return
    api.servers.catalogVersions(type).then(
      (list) => {
        const up = list.filter((v) => v.stable && newer(v.id, from))
        setVersions(up)
        setTo(up[0]?.id ?? '')
      },
      () => setVersions([])
    )
  }, [type, from])

  useEffect(() => {
    if (!to) return
    let live = true
    setPlan(null)
    setPlanError('')
    setPlanning(true)
    api.updates.migrationPlan(serverId, to).then(
      (p) => live && setPlan(p),
      (e) => live && setPlanError(errorMessage(e))
    ).finally(() => live && setPlanning(false))
    return () => {
      live = false
    }
  }, [serverId, to])

  const go = async () => {
    const id = `migrate-${Date.now()}`
    setTaskId(id)
    setError('')
    try {
      setResult(await api.updates.migrate(serverId, to, disableMissing, id))
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const count = (s: string) => plan?.items.filter((i) => i.status === s).length ?? 0
  const busy = !!taskId && !result && !error

  return (
    <Modal open onClose={busy ? () => undefined : onClose} width={640} icon={<RefreshCw className="size-4" />} title={t("Сменить версию Minecraft")} subtitle={server?.config.name}>
      {result ? (
        <div className="space-y-3">
          <div className={cx('rounded-xl border p-3.5 text-[13px]', result.ok ? 'border-brand/40 bg-brand/8' : 'border-warn/35 bg-warn/8')}>
            <div className="font-semibold">{result.ok ? t("Готово: сервер на Minecraft {0}", result.to) : t("Не взлетело — всё возвращено как было")}</div>
            <div className="mt-1 text-[12px] text-ink-2">
              {result.ok ? t("Обновлено модов и плагинов: {0}, выключено: {1}. Бэкап мира до перехода — во вкладке «Бэкапы».", result.updated, result.disabled) : t("Сервер снова на {0}, мир из бэкапа. Причина: {1}", from, result.reason ?? '')}
            </div>
          </div>
          <div className="flex justify-end border-t border-line-soft pt-3">
            <Button variant="primary" onClick={onClose}>
              {t("Закрыть")}
            </Button>
          </div>
        </div>
      ) : taskId ? (
        <div>
          {(progress?.steps ?? [t("Бэкап"), t("Новое ядро"), t("Моды и плагины"), t("Тестовый запуск")]).map((s, i) => {
            const cur = progress?.step ?? 0
            return <StepRow key={s} title={s} state={error && i === cur ? 'error' : i < cur ? 'done' : i === cur ? 'active' : 'pending'} phase={i === cur ? progress?.phase : undefined} progress={i === cur ? progress?.progress : undefined} />
          })}
          {error && (
            <div className="mt-1 flex items-start gap-2 rounded-xl border border-danger/25 bg-danger/8 p-3 text-[12.5px] text-danger-ink">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 flex-1 break-words">{error}</div>
            </div>
          )}
          {error && (
            <div className="mt-3 flex justify-end">
              <Button onClick={onClose}>{t("Закрыть")}</Button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-3 rounded-xl border border-line-soft bg-card p-3 text-[13px]">
            <span className="font-semibold">{from}</span>
            <ArrowRight className="size-4 text-ink-3" />
            {versions ? (
              versions.length ? (
                <Select className="w-40" value={to} onChange={(e) => setTo(e.target.value)}>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id}
                    </option>
                  ))}
                </Select>
              ) : (
                <span className="text-ink-3">{t("Новее версий для этого ядра нет")}</span>
              )
            ) : (
              <Spinner />
            )}
            <span className="ml-auto text-[11.5px] text-ink-3">{t("Понизить версию нельзя: мир не откроется")}</span>
          </div>

          <div className="rounded-xl border border-line-soft bg-card p-3 text-[12px]">
            <div className="mb-1.5 font-semibold text-[12.5px]">{t("Как пройдёт переход")}</div>
            <div className="text-ink-2">{t("Бэкап мира → новое ядро (и Java, если нужна новее) → моды и плагины под новую версию → тестовый запуск. Не запустился — программа сама вернёт старую версию, моды и мир из бэкапа.")}</div>
          </div>

          <div className="max-h-[260px] overflow-auto rounded-xl border border-line-soft">
            {planning ? (
              <div className="flex items-center justify-center p-6">
                <Spinner />
              </div>
            ) : planError ? (
              <div className="p-3 text-[12px] text-danger-ink">{planError}</div>
            ) : plan && plan.items.length === 0 ? (
              <div className="p-3 text-[12px] text-ink-3">{t("Модов и плагинов нет — поменяется только ядро.")}</div>
            ) : (
              plan?.items.map((i) => (
                <div key={i.file} className="flex items-center gap-2.5 border-b border-line-soft px-3 py-1.5 text-[12px] last:border-0">
                  {i.status === 'missing' ? <CircleX className="size-4 shrink-0 text-danger" /> : i.status === 'unknown' ? <CircleHelp className="size-4 shrink-0 text-warn" /> : <CircleCheck className="size-4 shrink-0 text-brand" />}
                  <span className="min-w-0 flex-1 truncate">{i.name ?? i.file}</span>
                  <span className="shrink-0 text-[11px] text-ink-3">
                    {i.status === 'update' ? t("обновится до {0}", i.newVersion ?? '') : i.status === 'ok' ? t("уже подходит") : i.status === 'missing' ? t("нет версии для {0}", to) : t("нет на Modrinth")}
                  </span>
                </div>
              ))
            )}
          </div>

          {plan && (plan.items.length > 0 || plan.blockers.length > 0) && (
            <div className="space-y-1.5 text-[12px]">
              {plan.blockers.map((b) => (
                <div key={b} className="text-danger-ink">
                  {b}
                </div>
              ))}
              {plan.warnings.map((w) => (
                <div key={w} className="text-warn-ink">
                  {w}
                </div>
              ))}
              {count('missing') > 0 && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="size-4 accent-brand" checked={disableMissing} onChange={(e) => setDisableMissing(e.target.checked)} />
                  {t("Выключить моды без версии ({0}) — включишь, когда авторы обновят", count('missing'))}
                </label>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
            <Button variant="ghost" onClick={onClose}>
              {t("Отмена")}
            </Button>
            <Button variant="primary" disabled={!plan || plan.blockers.length > 0 || !to} onClick={() => void go()}>
              {t("Перейти на {0}", to)}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
