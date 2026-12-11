// Drop .jar files anywhere in the window to install them into the selected server (mods/ or plugins/).
import { supportsAddons } from '@shared/minecraft'
import { useEffect, useRef, useState } from 'react'
import { PackagePlus } from 'lucide-react'
import { api } from '../api'
import { run, useApp, useSelected } from '../store'
import { t } from '@shared/i18n'

export function GlobalDrop() {
  const server = useSelected()
  const [active, setActive] = useState(false)
  const depth = useRef(0)

  useEffect(() => {
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files')
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth.current++
      setActive(true)
    }
    const onLeave = () => {
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setActive(false)
    }
    const onOver = (e: DragEvent) => e.preventDefault()
    const onDrop = async (e: DragEvent) => {
      e.preventDefault()
      depth.current = 0
      setActive(false)
      const sel = useApp.getState().selectedId
      if (!sel || !e.dataTransfer) return
      const files = [...e.dataTransfer.files]
      const jars = files.filter((f) => /\.jar$/i.test(f.name))
      const type = useApp.getState().servers.find((x) => x.config.id === sel)?.config.type
      if (jars.length && type && !supportsAddons(type)) {
        useApp.getState().toast('warning', t("На Vanilla моды и плагины не ставятся"), t("Создайте сервер Fabric/NeoForge (моды) или Paper (плагины) той же версии и перенесите мир кнопкой «Перенос мира»."))
        return
      }
      if (!jars.length) {
        useApp.getState().toast('warning', t("Нужны .jar файлы"), t("Перетащите моды или плагины (.jar). Чтобы скопировать другие файлы — используйте вкладку «Файлы»."))
        return
      }
      const res = await run(() => api.uploadFiles(jars).then((paths) => api.mods.install(sel, paths)))
      if (!res) return
      const ok = res.filter((r) => r.status !== 'failed')
      const bad = res.filter((r) => r.status === 'failed')
      if (ok.length) useApp.getState().toast('success', t("Установлено: {0}", ok.length), ok.map((r) => `${r.file}${r.status === 'replaced' ? t(" (заменён)") : ''}`).join('\n'))
      if (bad.length) useApp.getState().toast('error', t("Ошибок: {0}", bad.length), bad.map((r) => `${r.file}: ${r.error}`).join('\n'))
      useApp.setState((s) => ({ modsVersion: s.modsVersion + 1 }))
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  const tab = useApp((s) => s.tab)
  if (!active || !server || tab === 'files') return null
  return (
    <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-[#0b0d10]/75 backdrop-blur-sm animate-fade-in">
      <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-brand/70 bg-panel/90 px-14 py-10 shadow-2xl">
        <PackagePlus className="size-10 text-brand" />
        <div className="text-[16px] font-semibold">{t("Отпустите, чтобы установить")}</div>
        <div className="text-[12.5px] text-ink-3">
          {t(".jar будут скопированы в папку модов/плагинов сервера")} <span className="text-ink">{server.config.name}</span>
        </div>
      </div>
    </div>
  )
}
