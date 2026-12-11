// «Инструменты»: spark (what lags), Chunky (pre-generate), BlueMap (web map), reset Nether/End.
import { supportsAddons } from '@shared/minecraft'
import { useEffect, useMemo, useState } from 'react'
import { Activity, Download, ExternalLink, Globe, Map as MapIcon, RotateCcw, Wrench } from 'lucide-react'
import type { ServerToolsStatus, ToolId } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Input, Modal, ProgressBar } from '../components/ui'
import { t } from '@shared/i18n'

function Section({ icon, title, text, children }: { icon: React.ReactNode; title: string; text: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line-soft bg-[#171a20] p-3">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 text-ink-3">{icon}</div>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold">{title}</div>
          <div className="text-[11.5px] text-ink-3">{text}</div>
          <div className="mt-2 flex flex-wrap items-center gap-2">{children}</div>
        </div>
      </div>
    </div>
  )
}

export function ToolsDialog({ id }: { id: string }) {
  const close = () => useApp.getState().openDialog(null)
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const logs = useApp((s) => s.logs[id])
  const [st, setSt] = useState<ServerToolsStatus | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [sparkLink, setSparkLink] = useState('')
  const [radius, setRadius] = useState(2000)
  const online = server?.state.status === 'online'
  const addons = !server || supportsAddons(server.config.type)
  const running = server ? ['starting', 'online', 'stopping'].includes(server.state.status) : false
  const reload = async () => setSt((await run(() => api.tools.status(id))) ?? null)
  useEffect(() => {
    void reload()
  }, [id])

  const chunky = useMemo(() => {
    for (let i = (logs?.length ?? 0) - 1; i >= Math.max(0, (logs?.length ?? 0) - 300); i--) {
      const l = logs![i].text
      if (/Task finished for/i.test(l)) return { percent: 100, eta: '' }
      const m = /Processed:\s*[\d,]+\s*chunks\s*\((\d+(?:[.,]\d+)?)%\)(?:,\s*ETA:\s*([\d:]+))?/i.exec(l)
      if (m) return { percent: Number(m[1].replace(',', '.')), eta: m[2] ?? '' }
    }
    return null
  }, [logs])

  const install = async (tool: ToolId) => {
    setBusy(tool)
    const r = await run(() => api.tools.install(id, tool), t("Установлено. Перезапустите сервер, чтобы инструмент заработал."))
    setBusy(null)
    if (r) void reload()
  }
  const InstallBtn = ({ tool }: { tool: ToolId }) => (
    <Button size="sm" icon={<Download className="size-3.5" />} loading={busy === tool} disabled={!!busy || running} title={running ? t("Сначала остановите сервер") : undefined} onClick={() => void install(tool)}>
      {t("Установить с Modrinth")}
    </Button>
  )

  return (
    <Modal open onClose={close} width={620} icon={<Wrench className="size-4" />} title={t("Инструменты")} subtitle={server?.config.name}>
      {!st ? null : (
        <div className="space-y-3">
          {addons && (
            <>
          <Section icon={<Activity className="size-4" />} title={t("Что лагает (spark)")} text={t("Профилировщик за 30 секунд покажет, какие моды, мобы или чанки нагружают сервер. Отчёт откроется в браузере.")}>
            {st.installed.spark ? (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy === 'spark-run'}
                  disabled={!online || !!busy}
                  onClick={async () => {
                    setBusy('spark-run')
                    const url = await run(() => api.tools.sparkProfile(id))
                    setBusy(null)
                    if (url) setSparkLink(url)
                  }}
                >
                  {busy === 'spark-run' ? t("Профилируем 30 с…") : t("Найти причину лагов")}
                </Button>
                {sparkLink && (
                  <Button size="sm" icon={<ExternalLink className="size-3.5" />} onClick={() => void api.app.openExternal(sparkLink)}>
                    {t("Открыть отчёт")}
                  </Button>
                )}
                {!online && <span className="text-[11px] text-ink-3">{t("Доступно при запущенном сервере")}</span>}
              </>
            ) : (
              <InstallBtn tool="spark" />
            )}
          </Section>

          <Section icon={<Globe className="size-4" />} title={t("Прогрузка мира (Chunky)")} text={t("Заранее генерирует мир вокруг спавна — потом при исследовании не будет фризов. Можно ставить на ночь.")}>
            {st.installed.chunky ? (
              <>
                <span className="text-[12px] text-ink-2">{t("Радиус")}</span>
                <Input className="w-24" value={radius} onChange={(e) => setRadius(Math.max(100, Math.min(20000, Number(e.target.value) || 0)))} />
                <span className="text-[11px] text-ink-3">{t("блоков")}</span>
                <Button size="sm" variant="primary" disabled={!online} onClick={() => void run(() => api.tools.chunky(id, 'start', radius), t("Прогрузка запущена"))}>
                  {t("Старт")}
                </Button>
                <Button size="sm" disabled={!online} onClick={() => void run(() => api.tools.chunky(id, 'pause'))}>
                  {t("Пауза")}
                </Button>
                <Button size="sm" disabled={!online} onClick={() => void run(() => api.tools.chunky(id, 'continue'))}>
                  {t("Продолжить")}
                </Button>
                <Button size="sm" variant="ghost" disabled={!online} onClick={() => void run(() => api.tools.chunky(id, 'cancel'))}>
                  {t("Отменить")}
                </Button>
                {chunky && (
                  <div className="w-full">
                    <div className="mb-1 flex justify-between text-[11px] text-ink-3">
                      <span>{chunky.percent >= 100 ? t("Готово") : t("{0}% прогружено", chunky.percent.toFixed(1))}</span>
                      {chunky.eta && <span>ETA {chunky.eta}</span>}
                    </div>
                    <ProgressBar value={chunky.percent / 100} />
                  </div>
                )}
              </>
            ) : (
              <InstallBtn tool="chunky" />
            )}
          </Section>

          <Section icon={<MapIcon className="size-4" />} title={t("Карта мира в браузере (BlueMap)")} text={t("3D-карта с базами и игроками на http://localhost:{0}. Друзья в той же сети видят её по вашему локальному IP.", st.bluemapPort)}>
            {st.installed.bluemap ? (
              <>
                {st.bluemapNeedsAccept && (
                  <Button size="sm" variant="primary" onClick={async () => (await run(() => api.tools.acceptBluemap(id), t("Разрешено. Карта начнёт рисоваться"))) !== undefined && void reload()}>
                    {t("Разрешить BlueMap скачать ресурсы Minecraft")}
                  </Button>
                )}
                <Button size="sm" icon={<ExternalLink className="size-3.5" />} disabled={!online} onClick={() => void api.app.openExternal(`http://localhost:${st.bluemapPort}`)}>
                  {t("Открыть карту")}
                </Button>
              </>
            ) : (
              <InstallBtn tool="bluemap" />
            )}
          </Section>
            </>
          )}
          {!addons && (
            <div className="rounded-xl border border-line-soft bg-[#171a20] p-3 text-[12px] text-ink-3">
              {t("spark, Chunky и BlueMap — это моды и плагины, на Vanilla они не ставятся. Для них нужен сервер Paper или Fabric (мир можно перенести).")}
            </div>
          )}

          <Section icon={<RotateCcw className="size-4" />} title={t("Сброс измерений")} text={t("Незер или Энд создадутся заново (новые крепости, города Энда). Перед сбросом делается ручной бэкап. Сервер должен быть остановлен.")}>
            {(['nether', 'end'] as const).map((dim) => (
              <Button
                key={dim}
                size="sm"
                variant="danger"
                disabled={running || !(dim === 'nether' ? st.netherExists : st.endExists)}
                onClick={async () => {
                  const ok = await useApp.getState().confirm({
                    title: dim === 'nether' ? t("Сбросить Незер?") : t("Сбросить Энд?"),
                    message: t("Всё построенное в этом измерении исчезнет. Сначала будет сделан ручной бэкап — его можно восстановить."),
                    confirmLabel: t("Сбросить"),
                    danger: true
                  })
                  if (ok && (await run(() => api.tools.resetDimension(id, dim), t("Готово"))) !== undefined) void reload()
                }}
              >
                {dim === 'nether' ? t("Сбросить Незер") : t("Сбросить Энд")}
              </Button>
            ))}
          </Section>
        </div>
      )}
    </Modal>
  )
}
