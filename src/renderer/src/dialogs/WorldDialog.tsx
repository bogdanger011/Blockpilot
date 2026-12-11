// «Перенос мира»: put a singleplayer world on the server (from any launcher, a folder or a .zip)
// and take the server world home (.zip or straight into the game's saves).
import { useEffect, useState } from 'react'
import { Download, FileArchive, FolderOpen, Gamepad2, Globe2, Loader2, RefreshCw, Upload } from 'lucide-react'
import type { LocalWorld, WorldImportResult } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Modal } from '../components/ui'
import { dateLocale, t } from '@shared/i18n'

export function WorldDialog({ id }: { id: string }) {
  const close = () => useApp.getState().openDialog(null)
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const confirm = useApp((s) => s.confirm)
  const toast = useApp((s) => s.toast)
  const [worlds, setWorlds] = useState<LocalWorld[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const running = server ? ['starting', 'online', 'stopping'].includes(server.state.status) : false

  const load = async () => {
    setWorlds(null)
    setWorlds((await run(() => api.world.localWorlds())) ?? [])
  }
  useEffect(() => {
    void load()
  }, [])

  const done = (r: WorldImportResult | null | undefined) => {
    if (!r) return
    toast(
      'success',
      t("Мир «{0}» загружен", r.name),
      [r.upgraded ? t("Мир из {0} — сервер обновит его при запуске.", r.version ?? '?') : '', r.backupId ? t("Прежний мир сохранён в ручных бэкапах.") : ''].filter(Boolean).join(' ') || t("Запустите сервер — друзья окажутся в вашем мире.")
    )
    close()
  }
  const ask = async () =>
    (
      await confirm({
        title: t("Заменить мир сервера?"),
        message: t("Текущий мир сервера будет заменён. Перед этим BlockPilot сделает ручной бэкап — вернуть старый мир можно во вкладке «Бэкапы»."),
        confirmLabel: t("Заменить")
      })
    ).ok
  const importLocal = async (w: LocalWorld) => {
    if (!(await ask())) return
    setBusy(w.path)
    done(await run(() => api.world.importLocal(id, w.path)))
    setBusy(null)
  }
  const importPick = async (kind: 'folder' | 'zip') => {
    if (!(await ask())) return
    setBusy(kind)
    done(await run(() => api.world.importPick(id, kind)))
    setBusy(null)
  }
  const newer = (v?: string) => {
    if (!v || !server) return false
    const a = v.split('.').map(Number)
    const b = server.config.version.split('.').map(Number)
    if (a.some(isNaN) || b.some(isNaN)) return false
    for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
    return false
  }

  return (
    <Modal open onClose={close} width={680} icon={<Globe2 className="size-4" />} title={t("Перенос мира")} subtitle={server ? `${server.config.name} · Minecraft ${server.config.version}` : undefined}>
      <div className="space-y-4">
        <div className="rounded-xl border border-line-soft bg-[#171a20] p-3">
          <div className="flex items-center gap-2">
            <Upload className="size-4 text-brand" />
            <div className="flex-1 text-[13px] font-semibold">{t("Загрузить свой мир на сервер")}</div>
            <button className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Обновить")} onClick={() => void load()}>
              <RefreshCw className="size-3.5" />
            </button>
          </div>
          <div className="mt-0.5 text-[11.5px] text-ink-3">
            {running ? t("Сначала остановите сервер — мир заменяется, пока он выключен.") : t("Миры из «Одиночной игры» на этом компьютере: Minecraft Launcher, Prism, Modrinth App, CurseForge.")}
          </div>
          <div className="mt-2 max-h-[300px] space-y-1 overflow-y-auto">
            {worlds === null ? (
              <div className="flex items-center gap-2 py-4 text-[12px] text-ink-3">
                <Loader2 className="size-4 animate-spin" /> {t("Ищем миры…")}
              </div>
            ) : worlds.length === 0 ? (
              <div className="py-3 text-[12px] text-ink-3">{t("Одиночных миров не нашлось. Выберите папку мира или .zip вручную.")}</div>
            ) : (
              worlds.map((w) => (
                <div key={w.path} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-elevated/60">
                  {w.iconDataUrl ? (
                    <img src={w.iconDataUrl} alt="" className="size-9 rounded-md [image-rendering:pixelated]" />
                  ) : (
                    <div className="flex size-9 items-center justify-center rounded-md bg-[#232833]">
                      <Gamepad2 className="size-4 text-ink-3" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-semibold">{w.name}</div>
                    <div className="truncate text-[11px] text-ink-3">
                      {w.launcher}
                      {w.version && <> · {w.version}</>}
                      {w.lastPlayed && <> · {new Date(w.lastPlayed).toLocaleDateString(dateLocale())}</>}
                      {newer(w.version) && <span className="text-[#fca5a5]"> · {t("новее сервера")}</span>}
                    </div>
                  </div>
                  <Button size="sm" disabled={running || !!busy || newer(w.version)} loading={busy === w.path} title={newer(w.version) ? t("Мир из более новой версии не откроется на этом сервере") : undefined} onClick={() => void importLocal(w)}>
                    {t("На сервер")}
                  </Button>
                </div>
              ))
            )}
          </div>
          <div className="mt-2 flex gap-2 border-t border-line-soft pt-2">
            <Button size="sm" icon={<FolderOpen className="size-3.5" />} disabled={running || !!busy} loading={busy === 'folder'} onClick={() => void importPick('folder')}>
              {t("Выбрать папку…")}
            </Button>
            <Button size="sm" icon={<FileArchive className="size-3.5" />} disabled={running || !!busy} loading={busy === 'zip'} onClick={() => void importPick('zip')}>
              {t("Из .zip…")}
            </Button>
          </div>
        </div>

        <div className="rounded-xl border border-line-soft bg-[#171a20] p-3">
          <div className="flex items-center gap-2">
            <Download className="size-4 text-info" />
            <div className="text-[13px] font-semibold">{t("Забрать мир сервера себе")}</div>
          </div>
          <div className="mt-0.5 text-[11.5px] text-ink-3">{t("Незер и Энд кладутся внутрь, мир открывается в одиночной игре. Можно и на работающем сервере — сохранение на время копирования приостанавливается.")}</div>
          <div className="mt-2 flex gap-2">
            <Button
              variant="primary"
              size="sm"
              icon={<Gamepad2 className="size-3.5" />}
              loading={busy === 'game'}
              disabled={!!busy}
              onClick={async () => {
                setBusy('game')
                const r = await run(() => api.world.exportToGame(id))
                setBusy(null)
                if (r) toast('success', t("Мир в одиночной игре"), t("Откройте Minecraft → «Одиночная игра»: {0}", r.path))
              }}
            >
              {t("В мой Minecraft")}
            </Button>
            <Button
              size="sm"
              icon={<FileArchive className="size-3.5" />}
              loading={busy === 'export'}
              disabled={!!busy}
              onClick={async () => {
                setBusy('export')
                const r = await run(() => api.world.exportZip(id))
                setBusy(null)
                if (r) toast('success', t("Мир сохранён"), `${r.path} · ${r.sizeMB} MB`)
              }}
            >
              {t("Скачать .zip")}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
