// The BlockPilot+ lock shown in place of a paid action: what it is, the price, subscribe / "I subscribed".
import { Lock, RefreshCw, Send } from 'lucide-react'
import { ROLLBACK_STARS, SUBSCRIPTION_SERVERS, plusActive } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button } from './ui'
import { t } from '@shared/i18n'

/** The subscription is paid (or this build has no cloud). */
export function usePlus(): boolean {
  return plusActive(useApp((s) => s.cloud))
}

export function PlusLock({ title }: { title: string }) {
  const toast = useApp((s) => s.toast)
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-elevated px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <Lock className="mt-0.5 size-4 shrink-0 text-ink-3" />
        <div className="text-[12px] leading-relaxed">
          <div className="font-semibold text-ink">{title}</div>
          <div className="text-ink-3">
            {t("Подписка BlockPilot+: {0} ⭐ в месяц в Telegram-боте BlockPilot. Откат игрока и участков мира, история вещей, чат с Telegram и +{1} сервера к лимиту. Отмена в любой момент.", ROLLBACK_STARS, SUBSCRIPTION_SERVERS)}
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" size="sm" icon={<Send className="size-3.5" />} onClick={() => void run(() => api.cloud.openRollback())}>
          {t("Оформить в Telegram")}
        </Button>
        <Button
          size="sm"
          icon={<RefreshCw className="size-3.5" />}
          onClick={async () => {
            const st = await run(() => api.cloud.refresh())
            if (st) useApp.setState({ cloud: st })
            if (st && !plusActive(st)) toast('info', st.telegram ? t("Подписка пока не найдена") : t("Сначала привяжите Telegram: Настройки → Аккаунт"))
          }}
        >
          {t("Я оформил")}
        </Button>
      </div>
    </div>
  )
}
