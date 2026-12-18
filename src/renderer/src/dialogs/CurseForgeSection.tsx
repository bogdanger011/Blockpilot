// Settings → CurseForge API key (free, from console.curseforge.com). Stored encrypted on this computer.
import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Input } from '../components/ui'
import { t } from '@shared/i18n'

export function CurseForgeSection() {
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [builtin, setBuiltin] = useState(false)
  const [own, setOwn] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useApp((s) => s.toast)
  useEffect(() => {
    void api.mods.curseforgeStatus().then((s) => {
      setConfigured(s.configured)
      setBuiltin(!!s.builtin)
    })
  }, [])
  if (configured === null) return null
  return (
    <div className="rounded-xl border border-line-soft bg-card p-3 text-[12px]">
      <div className="mb-1.5 flex items-center gap-2 text-[13px] font-semibold">
        <KeyRound className="size-4 text-ink-3" />
        {t("Каталог CurseForge")}
      </div>
      {configured ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-2">{t("Ключ сохранён — в каталоге модов появилась вкладка CurseForge.")}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (await run(() => api.mods.setCurseforgeKey(''))) {
                setConfigured(false)
                toast('success', t("Ключ CurseForge удалён"))
              }
            }}
          >
            {t("Удалить ключ")}
          </Button>
        </div>
      ) : builtin && !own ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-2">{t("CurseForge работает: ключ уже встроен в программу. Моды и сборки CurseForge доступны в каталогах.")}</span>
          <Button size="sm" variant="ghost" onClick={() => setOwn(true)}>
            {t("Свой ключ")}
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-ink-3">
            {t("CurseForge пускает сторонние программы только с личным ключом. Он бесплатный: войдите на console.curseforge.com → API keys → скопируйте ключ и вставьте сюда. Ключ хранится зашифрованным на этом компьютере.")}
          </p>
          <div className="flex gap-2">
            <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="$2a$10$…" />
            <Button
              variant="primary"
              loading={busy}
              disabled={!key.trim()}
              onClick={async () => {
                setBusy(true)
                const r = await run(() => api.mods.setCurseforgeKey(key), t("Ключ CurseForge проверен и сохранён"))
                setBusy(false)
                if (r) {
                  setConfigured(r.configured)
                  setKey('')
                }
              }}
            >
              {t("Проверить и сохранить")}
            </Button>
          </div>
          <button className="text-[11.5px] text-brand hover:underline" onClick={() => void api.app.openExternal('https://console.curseforge.com/')}>
            {t("Открыть console.curseforge.com")}
          </button>
        </div>
      )}
    </div>
  )
}
