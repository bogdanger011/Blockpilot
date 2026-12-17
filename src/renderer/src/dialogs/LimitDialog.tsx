import { History, Send, Star } from 'lucide-react'
import { ROLLBACK_STARS, SUBSCRIPTION_SERVERS } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Modal } from '../components/ui'
import { t } from '@shared/i18n'
import { NoCloudNote } from '../components/PlusLock'

export function LimitDialog() {
  const close = () => useApp.getState().openDialog(null)
  const cloud = useApp((s) => s.cloud)
  const count = useApp((s) => s.servers.length)
  return (
    <Modal open onClose={close} width={460} icon={<Star className="size-4" />} title={t("Лимит серверов")} subtitle={t("Используется {0} из {1}", count, cloud?.maxServers ?? '∞')}>
      <div className="space-y-3 text-[12.5px] leading-relaxed text-ink-2">
        {cloud?.enabled === false ? (
          <NoCloudNote title={t("Бесплатно доступно {0} сервера", cloud.free)} />
        ) : (
          <>
        <p>
          {t("Бесплатно доступно")} {cloud?.free ?? 2} {t("сервера. Больше слотов можно получить за ⭐ Telegram Stars в нашем боте — они действуют для всех ваших установок, привязанных к Telegram.")}
        </p>
        <p className="rounded-lg border border-line bg-elevated px-3 py-2">
          {t("Или подписка BlockPilot+ за {0} ⭐ в месяц: +{1} сервера к лимиту, пока она оплачена, откат игрока и участков мира, история вещей и чат с Telegram.", ROLLBACK_STARS, SUBSCRIPTION_SERVERS)}
        </p>
        {!cloud?.telegram && <p className="text-ink-3">{t("Сначала привяжите Telegram, чтобы покупка применилась к этой установке.")}</p>}
        <div className="flex gap-2 pt-1">
          {!cloud?.telegram && (
            <Button icon={<Send className="size-4" />} onClick={() => void run(() => api.cloud.linkTelegram())}>
              {t("Привязать Telegram")}
            </Button>
          )}
          <Button variant="primary" icon={<Star className="size-4" />} onClick={() => void run(() => api.cloud.openBot())}>
            {t("Купить слоты в боте")}
          </Button>
          <Button icon={<History className="size-4" />} onClick={() => void run(() => api.cloud.openRollback())}>
            {"BlockPilot+"}
          </Button>
        </div>
        <p className="text-[11.5px] text-ink-3">{t("После оплаты нажмите «Обновить» в Настройки → Аккаунт или подождите пару минут.")}</p>
          </>
        )}
      </div>
    </Modal>
  )
}
