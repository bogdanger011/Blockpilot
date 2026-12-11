// Shown when the server stopped because it needs another Java: one click downloads it and restarts.
import { Coffee, Download } from 'lucide-react'
import type { ServerSummary } from '@shared/types'
import { api } from '../api'
import { run } from '../store'
import { Button, ProgressBar } from './ui'
import { useJavaInstaller } from '../dialogs/AddServerDialog'
import { t } from '@shared/i18n'

export function JavaFixBanner({ server }: { server: ServerSummary }) {
  const java = useJavaInstaller()
  const req = server.state.javaRequired
  const st = server.state.status
  if (!req || st === 'online' || st === 'starting' || st === 'stopping') return null
  const id = server.config.id
  return (
    <div className="mx-6 mb-3 flex items-center gap-3 rounded-xl border border-warn/30 bg-warn/8 px-4 py-2.5 animate-fade-in">
      <Coffee className="size-4 shrink-0 text-warn" />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-semibold">{t("Этому серверу нужна Java")} {req}</div>
        <div className="text-[11.5px] text-ink-3">
          {java.progress ? java.progress.phase : t("Сервер не запустился на текущей Java. BlockPilot скачает подходящую (Eclipse Temurin) и перезапустит сервер.")}
        </div>
        {java.progress && <ProgressBar value={java.progress.progress ?? 0} tone="yellow" className="mt-1.5" />}
      </div>
      <Button
        variant="warn-solid"
        icon={<Download className="size-4" />}
        loading={java.busy}
        onClick={async () => {
          const j = await java.install(req)
          if (!j) return
          await run(() => api.servers.update(id, { javaPath: j.path }))
          await run(() => api.servers.start(id), t("Java {0} установлена, сервер запускается", j.major))
        }}
      >
        {t("Установить Java")} {req} {t("и запустить")}
      </Button>
    </div>
  )
}
