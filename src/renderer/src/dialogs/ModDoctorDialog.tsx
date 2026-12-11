// «Проверка модов»: what is wrong with the mods folder and one-click fixes (Modrinth downloads, updates, duplicates).
import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, Play, Stethoscope, Wrench, XCircle } from 'lucide-react'
import type { ModDoctorReport, ModFixResult, ModIssue } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Modal, cx } from '../components/ui'
import { t } from '@shared/i18n'

const KIND_LABEL: Record<ModIssue['kind'], string> = {
  missing: t("Не хватает мода"),
  version: t("Не та версия"),
  duplicate: t("Дубликат"),
  incompatible: t("Конфликт")
}

export function ModDoctorDialog({ id, fromStart }: { id: string; fromStart?: boolean }) {
  const close = () => useApp.getState().openDialog(null)
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const [report, setReport] = useState<ModDoctorReport | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<ModFixResult | null>(null)
  const load = async () => setReport((await run(() => api.mods.doctor(id))) ?? null)
  useEffect(() => {
    void load()
  }, [id])

  const errors = report?.issues.filter((i) => i.severity === 'error') ?? []
  const fixable = report?.issues.filter((i) => i.fixable && i.severity === 'error') ?? []
  const fix = async (modIds?: string[]) => {
    setBusy(modIds?.[0] ?? '*')
    const r = await run(() => api.mods.fixIssues(id, modIds))
    setBusy(null)
    if (r) setResult(r)
    await load()
  }
  const start = async (skip: boolean) => {
    close()
    await run(() => api.servers.start(id, { skipModCheck: skip }))
  }

  return (
    <Modal
      open
      onClose={close}
      width={640}
      icon={<Stethoscope className="size-4" />}
      title={t("Проверка модов")}
      subtitle={server ? `${server.config.name} · ${report ? t("модов: {0}", report.mods) : '…'}` : ''}
      footer={
        <>
          {fromStart && errors.length > 0 && (
            <Button variant="ghost" onClick={() => void start(true)}>
              {t("Всё равно запустить")}
            </Button>
          )}
          <Button variant="ghost" onClick={close}>
            {t("Закрыть")}
          </Button>
          {fixable.length > 0 ? (
            <Button variant="primary" icon={<Wrench className="size-4" />} loading={busy === '*'} disabled={!!busy} onClick={() => void fix()}>
              {t("Исправить всё ({0})", fixable.length)}
            </Button>
          ) : (
            report && errors.length === 0 && fromStart && (
              <Button variant="primary" icon={<Play className="size-4" />} onClick={() => void start(false)}>
                {t("Запустить")}
              </Button>
            )
          )}
        </>
      }
    >
      {!report ? (
        <div className="flex h-40 items-center justify-center gap-2 text-[12.5px] text-ink-3">
          <Loader2 className="size-4 animate-spin" /> {t("Читаем моды и их зависимости…")}
        </div>
      ) : (
        <div className="space-y-3">
          {result && (
            <div className="rounded-xl border border-line-soft bg-[#171a20] p-3 text-[12px] animate-fade-in">
              {result.fixed.length > 0 && (
                <div className="flex gap-2 text-brand">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
                  <span>{t("Исправлено: {0}", result.fixed.join(', '))}</span>
                </div>
              )}
              {result.failed.map((f) => (
                <div key={f.modId} className="mt-1 flex gap-2 text-[#fca5a5]">
                  <XCircle className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {f.modId}: {f.error}
                  </span>
                </div>
              ))}
            </div>
          )}
          {report.issues.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl border border-brand/30 bg-brand/8 p-4">
              <CheckCircle2 className="size-5 text-brand" />
              <div>
                <div className="text-[13px] font-semibold">{t("С модами всё в порядке")}</div>
                <div className="text-[11.5px] text-ink-3">{t("Все зависимости на месте, версии подходят к Minecraft {0}.", server?.config.version ?? '')}</div>
              </div>
            </div>
          ) : (
            <div className="max-h-[52vh] space-y-2 overflow-auto pr-1">
              {report.issues.map((i) => (
                <div key={`${i.kind}:${i.modId}`} className={cx('flex items-start gap-3 rounded-xl border p-3', i.severity === 'error' ? 'border-danger/25 bg-danger/6' : 'border-warn/25 bg-warn/6')}>
                  {i.severity === 'error' ? <XCircle className="mt-0.5 size-4 shrink-0 text-[#f87171]" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">{KIND_LABEL[i.kind]}</div>
                    <div className="text-[12.5px] leading-relaxed">{i.message}</div>
                    {i.files && i.files.length > 0 && <div className="mt-0.5 truncate font-mono text-[10.5px] text-ink-3">{i.files.join(' · ')}</div>}
                  </div>
                  {i.fixable && (
                    <Button size="sm" loading={busy === i.modId} disabled={!!busy} onClick={() => void fix([i.modId])}>
                      {i.kind === 'missing' ? t("Скачать") : i.kind === 'duplicate' ? t("Убрать лишнее") : t("Обновить@@mod")}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="text-[11px] text-ink-3">{t("Недостающие моды скачиваются с Modrinth под ваш загрузчик и версию Minecraft. Замененные файлы уходят в корзину.")}</p>
        </div>
      )}
    </Modal>
  )
}
