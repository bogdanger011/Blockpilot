import { ScrollText } from 'lucide-react'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Modal } from '../components/ui'
import { t } from '@shared/i18n'

export function EulaDialog({ id }: { id: string }) {
  const close = () => useApp.getState().openDialog(null)
  return (
    <Modal
      open
      onClose={close}
      width={480}
      icon={<ScrollText className="size-4" />}
      title={t("Нужно принять Minecraft EULA")}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t("Отмена")}
          </Button>
          <Button
            variant="primary"
            onClick={async () => {
              close()
              await run(() => api.servers.acceptEula(id))
              await run(() => api.servers.start(id))
            }}
          >
            {t("Принять и запустить")}
          </Button>
        </>
      }
    >
      <p className="text-[12.5px] leading-relaxed text-ink-2">
        {t("Перед первым запуском сервер требует согласия с лицензионным соглашением Minecraft. BlockPilot запишет")} <span className="font-mono text-ink">eula=true</span> {t("в")}{' '}
        <span className="font-mono text-ink">eula.txt</span>.
      </p>
      <button className="mt-2 text-[12.5px] text-brand hover:underline" onClick={() => void api.app.openExternal('https://aka.ms/MinecraftEULA')}>
        {t("Прочитать EULA →")}
      </button>
    </Modal>
  )
}
