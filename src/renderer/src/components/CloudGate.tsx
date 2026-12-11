// First-run data notice (cloud builds only) and the full-screen ban screen.
import { useState } from 'react'
import { Ban, Check, LogOut, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button } from './ui'
import { LogoMark } from './Logo'
import { t } from '@shared/i18n'

export function ConsentScreen() {
  const [busy, setBusy] = useState(false)
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-[#0b0d10]/90 p-6 backdrop-blur-sm animate-fade-in">
      <div className="w-full max-w-[560px] rounded-2xl border border-line bg-panel p-6 shadow-2xl animate-pop-in">
        <div className="mb-4 flex items-center gap-3">
          <LogoMark size={40} />
          <div>
            <h2 className="text-[17px] font-semibold">{t("Добро пожаловать в BlockPilot")}</h2>
            <p className="text-[12px] text-ink-3">{t("Перед началом — коротко о данных")}</p>
          </div>
        </div>
        <p className="text-[12.5px] leading-relaxed text-ink-2">
          {t("BlockPilot подключается к облачному сервису: он хранит лимит серверов, покупки через Telegram и помогает поддержке. Без него программа не работает.")}
        </p>
        <div className="mt-3 grid grid-cols-2 gap-3 text-[12px]">
          <div className="rounded-xl border border-line-soft bg-[#171a20] p-3">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-[#4ade80]">
              <Check className="size-3.5" /> {t("Отправляется")}
            </div>
            <ul className="list-disc space-y-0.5 pl-4 text-ink-2">
              <li>{t("случайный ID этой установки")}</li>
              <li>{t("версия программы, ОС, язык системы")}</li>
              <li>{t("количество ваших серверов")}</li>
              <li>{t("Telegram ID и @username — только если привяжете")}</li>
            </ul>
          </div>
          <div className="rounded-xl border border-line-soft bg-[#171a20] p-3">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-[#f87171]">
              <X className="size-3.5" /> {t("Не отправляется")}
            </div>
            <ul className="list-disc space-y-0.5 pl-4 text-ink-2">
              <li>{t("миры, файлы, логи и настройки серверов")}</li>
              <li>{t("ники и IP ваших игроков")}</li>
              <li>{t("пароли, ключи RCON")}</li>
              <li>{t("IP вашего компьютера не сохраняется")}</li>
            </ul>
          </div>
        </div>
        <p className="mt-3 text-[11.5px] text-ink-3">{t("Запросы подписываются ключом этой установки. Администратор сервиса может ограничить доступ при нарушении правил.")}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" icon={<LogOut className="size-4" />} onClick={() => void api.cloud.decline()}>
            {t("Выйти")}
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={busy}
            icon={<ShieldCheck className="size-4" />}
            onClick={async () => {
              setBusy(true)
              const st = await run(() => api.cloud.acceptConsent())
              setBusy(false)
              if (st) useApp.setState({ cloud: st })
            }}
          >
            {t("Принять и продолжить")}
          </Button>
        </div>
      </div>
    </div>
  )
}

export function BanScreen({ reason }: { reason?: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-[#0b0d10]/95 p-6 animate-fade-in">
      <div className="w-full max-w-[480px] rounded-2xl border border-danger/35 bg-panel p-6 text-center shadow-2xl">
        <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-danger/15">
          <Ban className="size-6 text-danger" />
        </div>
        <h2 className="text-[17px] font-semibold">{t("Доступ к BlockPilot заблокирован")}</h2>
        <p className="mt-1.5 text-[12.5px] text-ink-2">{reason ? t("Причина: {0}", reason) : t("Администратор ограничил доступ для этой установки.")}</p>
        <p className="mt-2 text-[11.5px] text-ink-3">{t("Если это ошибка — напишите в поддержку через Telegram-бота командой /paysupport.")}</p>
        <div className="mt-5 flex justify-center gap-2">
          <Button
            loading={busy}
            icon={<RefreshCw className="size-4" />}
            onClick={async () => {
              setBusy(true)
              const st = await run(() => api.cloud.refresh())
              setBusy(false)
              if (st) useApp.setState({ cloud: st })
            }}
          >
            {t("Проверить снова")}
          </Button>
          <Button variant="danger" icon={<LogOut className="size-4" />} onClick={() => void api.app.close()}>
            {t("Остановить серверы и выйти")}
          </Button>
        </div>
      </div>
    </div>
  )
}
