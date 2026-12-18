// Settings → Google Drive: connect the user's own Drive, copy backups there, how many copies and how often.
import { useEffect, useState } from 'react'
import { HardDriveUpload } from 'lucide-react'
import type { DriveSettings, DriveStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Field, Input, Toggle } from '../components/ui'
import { t } from '@shared/i18n'

export function DriveSection() {
  const [st, setSt] = useState<DriveStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useApp((s) => s.toast)
  const confirm = useApp((s) => s.confirm)
  useEffect(() => {
    void api.drive.status().then(setSt)
  }, [])
  if (!st?.available) return null

  const patch = async (p: Partial<DriveSettings>) => {
    const s = await run(() => api.drive.updateSettings(p))
    if (s) setSt({ ...st, settings: s })
  }

  return (
    <div className="rounded-xl border border-line-soft bg-card p-3 text-[12px]">
      <div className="mb-1.5 flex items-center gap-2 text-[13px] font-semibold">
        <HardDriveUpload className="size-4 text-ink-3" />
        Google Drive
      </div>
      {!st.connected ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-2">{t("Бэкапы будут копироваться в твой Google Drive — мир не пропадёт, даже если сломается компьютер.")}</span>
          {st.canConnect ? (
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                setBusy(true)
                toast('info', t("Войдите в Google в открывшемся браузере"))
                const r = await run(() => api.drive.connect())
                setBusy(false)
                if (r) {
                  setSt(r)
                  toast('success', t("Google Drive подключён"), r.email)
                }
              }}
            >
              {t("Подключить Google Drive")}
            </Button>
          ) : (
            <span className="text-ink-3">{t("Подключается в программе на компьютере")}</span>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-semibold text-ink">{t("Google Drive подключён")}</div>
              <div className="truncate text-ink-3">
                {st.email ? `${st.email} · ` : ''}
                {t("BlockPilot видит только свою папку «BlockPilot backups»")}
              </div>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                const r = await confirm({ title: t("Отключить Google Drive?"), message: t("Новые бэкапы перестанут копироваться. Копии, которые уже на Диске, останутся там."), confirmLabel: t("Отключить") })
                if (!r.ok) return
                const s = await run(() => api.drive.disconnect())
                if (s) setSt(s)
              }}
            >
              {t("Отключить")}
            </Button>
          </div>
          <label className="flex items-center gap-2.5">
            <Toggle checked={st.settings.enabled} onChange={(v) => void patch({ enabled: v })} />
            <span className="text-ink-2">{t("Копировать бэкапы на Google Drive")}</span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("Хранить копий на сервер")}>
              <Input type="number" min={1} max={50} defaultValue={st.settings.keep} onBlur={(e) => void patch({ keep: Number(e.target.value) || 3 })} />
            </Field>
            <Field label={t("Автобэкапы не чаще, раз в (часов)")}>
              <Input type="number" min={1} max={168} defaultValue={st.settings.everyHours} onBlur={(e) => void patch({ everyHours: Number(e.target.value) || 6 })} />
            </Field>
          </div>
          <p className="text-ink-3">{t("Ручные бэкапы уходят на Диск сразу. Бесплатно Google даёт 15 ГБ.")}</p>
        </div>
      )}
    </div>
  )
}
