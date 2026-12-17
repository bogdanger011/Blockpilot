// After a crash: the reason in plain words and a button that fixes it when BlockPilot can.
import { useState } from 'react'
import { LifeBuoy, Stethoscope, Wrench, X } from 'lucide-react'
import type { ServerSummary } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button } from './ui'
import { t } from '@shared/i18n'

export function DiagnosisBanner({ server }: { server: ServerSummary }) {
  const d = server.state.diagnosis
  const [busy, setBusy] = useState(false)
  const st = server.state.status
  if (!d || st === 'online' || st === 'starting' || st === 'stopping') return null
  const id = server.config.id
  const fixable = d.issues.some((i) => i.fixable && i.severity === 'error')
  return (
    <div className="mx-6 mb-3 flex items-center gap-3 rounded-xl border border-danger/30 bg-danger/8 px-4 py-2.5 animate-fade-in">
      <LifeBuoy className="size-4 shrink-0 text-danger-ink" />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-semibold">{d.title}</div>
        <div className="text-[11.5px] text-ink-3">{d.issues[0]?.message ?? d.explanation}</div>
      </div>
      {d.hint === 'mods' && (
        <Button icon={<Stethoscope className="size-4" />} onClick={() => useApp.getState().openDialog({ kind: 'mods-doctor', id })}>
          {t("Подробнее")}
        </Button>
      )}
      {fixable && (
        <Button
          variant="primary"
          icon={<Wrench className="size-4" />}
          loading={busy}
          onClick={async () => {
            setBusy(true)
            const r = await run(() => api.mods.fixIssues(id))
            setBusy(false)
            if (!r) return
            if (r.failed.length) useApp.getState().openDialog({ kind: 'mods-doctor', id })
            else await run(() => api.servers.start(id), t("Исправлено: {0}. Сервер запускается", r.fixed.join(', ')))
          }}
        >
          {t("Исправить и запустить")}
        </Button>
      )}
      {d.hint === 'config' && (
        <Button
          variant="primary"
          icon={<Wrench className="size-4" />}
          loading={busy}
          onClick={async () => {
            setBusy(true)
            const r = await run(() => api.servers.resetBrokenConfigs(id))
            setBusy(false)
            if (r) await run(() => api.servers.start(id), t("Настройки сброшены: {0}. Сервер запускается", r.length))
          }}
        >
          {t("Сбросить битые настройки и запустить")}
        </Button>
      )}
      {d.hint === 'memory' && (
        <Button onClick={() => useApp.getState().openDialog({ kind: 'server-settings', id })}>{t("Настройки запуска")}</Button>
      )}
      <button className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Скрыть")} onClick={() => void run(() => api.servers.dismissDiagnosis(id))}>
        <X className="size-3.5" />
      </button>
    </div>
  )
}
