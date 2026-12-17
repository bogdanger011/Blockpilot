// Everyone died in a hardcore run: the world is wiped when the countdown ends, unless cancelled here.
import { Skull } from 'lucide-react'
import type { ServerSummary } from '@shared/types'
import { api } from '../api'
import { run } from '../store'
import { useNow } from '../lib/hooks'
import { Button } from './ui'
import { t } from '@shared/i18n'

export function HardcoreWipeBanner({ server }: { server: ServerSummary }) {
  const now = useNow(1000)
  const at = server.state.hardcoreWipeAt
  if (!at) return null
  const left = Math.max(0, Math.ceil((at - now) / 1000))
  return (
    <div className="mx-6 mb-3 flex items-center gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 animate-fade-in">
      <Skull className="size-4 shrink-0 text-danger" />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-semibold">{t("Все погибли. Мир будет удалён через {0} с", left)}</div>
        <div className="text-[11.5px] text-ink-3">{t("Мир уйдёт на кладбище, бэкапы удалятся, начнётся новый забег с новым миром.")}</div>
      </div>
      <Button variant="danger" onClick={() => void run(() => api.admin.cancelHardcoreWipe(server.config.id), t("Удаление отменено"))}>
        {t("Отменить удаление")}
      </Button>
    </div>
  )
}
