// Shown when the server turned a player away: why, in plain words, and the one-click fix.
import { useState } from 'react'
import { ListPlus, ShieldOff, UserX, X } from 'lucide-react'
import type { ServerSummary } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, IconButton } from './ui'
import { doAction } from '../players/PlayerActionDialog'
import { t } from '@shared/i18n'

/** A refusal older than this is not news any more. */
const FRESH_MS = 30 * 60_000

export function FailedLoginBanner({ server }: { server: ServerSummary }) {
  const [hidden, setHidden] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const f = server.state.failedLogin
  if (!f || server.state.status !== 'online' || hidden === f.at || Date.now() - f.at > FRESH_MS) return null
  const id = server.config.id
  const who = f.name ?? t("Игрок")
  const version = f.need ?? server.state.detectedVersion ?? server.config.version

  const allowCracked = async () => {
    const ok = await useApp.getState().confirm({
      title: t("Пускать без лицензии?"),
      message: t(
        "Друзья с TLauncher и другими лаунчерами без лицензии смогут зайти. Но зайти под любым ником, даже под вашим, сможет любой, кто знает адрес: включите белый список во вкладке «Админ-панель» и добавьте туда ники друзей. Игроки с лицензией, которые уже играли на этом сервере, появятся заново с пустым инвентарём. Сервер перезапустится."
      ),
      confirmLabel: t("Разрешить и перезапустить")
    })
    if (!ok.ok) return
    setBusy(true)
    try {
      // run() gives undefined both for a failure and for a void success: return true on success
      if (!(await run(async () => (await api.properties.save(id, { 'online-mode': 'false' }), true)))) return
      await run(() => api.servers.restart(id), t("Вход без лицензии разрешён, сервер перезапускается"))
      setHidden(f.at)
    } finally {
      setBusy(false)
    }
  }

  const addToWhitelist = async () => {
    if (!f.name) return
    setBusy(true)
    try {
      if (await doAction(id, { type: 'whitelist-add', player: f.name }, t("{0} добавлен в белый список — пусть заходит снова", f.name))) setHidden(f.at)
    } finally {
      setBusy(false)
    }
  }

  const text =
    f.reason === 'auth'
      ? { title: t("{0} не смог зайти: игра без лицензии", who), hint: t("Похоже, друг играет через TLauncher или другой лаунчер без лицензии. Сервер пускает только лицензионные аккаунты.") }
      : f.reason === 'whitelist'
        ? { title: t("{0} не смог зайти: его нет в белом списке", who), hint: t("На сервере включён белый список. Добавьте ник, и игрок сможет зайти.") }
        : { title: t("{0} не смог зайти: другая версия Minecraft", who), hint: t("На сервере версия {0}. Пусть выберет её в лаунчере и зайдёт снова.", version) }

  return (
    <div className="mx-6 mb-3 flex items-center gap-3 rounded-xl border border-warn/30 bg-warn/8 px-4 py-2.5 animate-fade-in">
      <UserX className="size-4 shrink-0 text-warn" />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-semibold">{text.title}</div>
        <div className="text-[11.5px] text-ink-3">{text.hint}</div>
      </div>
      {f.reason === 'auth' && (
        <Button variant="warn-solid" icon={<ShieldOff className="size-4" />} loading={busy} onClick={() => void allowCracked()}>
          {t("Разрешить вход без лицензии")}
        </Button>
      )}
      {f.reason === 'whitelist' && f.name && (
        <Button variant="warn-solid" icon={<ListPlus className="size-4" />} loading={busy} onClick={() => void addToWhitelist()}>
          {t("Добавить в белый список")}
        </Button>
      )}
      <IconButton title={t("Скрыть")} onClick={() => setHidden(f.at)}>
        <X className="size-4" />
      </IconButton>
    </div>
  )
}
