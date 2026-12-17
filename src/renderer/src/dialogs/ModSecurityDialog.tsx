// Mods → «Безопасность»: every mod and plugin checked against Modrinth and known malware indicators.
import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, HelpCircle, Loader2, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react'
import type { ModRisk, ModSecurityItem, ModSecurityReport } from '@shared/types'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { useCan } from '../access'
import { Badge, Button, Modal } from '../components/ui'
import { t } from '@shared/i18n'

const RISK: Record<ModRisk, { tone: 'green' | 'gray' | 'yellow' | 'red'; label: () => string; icon: typeof ShieldCheck }> = {
  verified: { tone: 'green', label: () => t("проверен Modrinth"), icon: CheckCircle2 },
  unknown: { tone: 'gray', label: () => t("источник неизвестен"), icon: HelpCircle },
  suspicious: { tone: 'yellow', label: () => t("подозрительно"), icon: AlertTriangle },
  danger: { tone: 'red', label: () => t("опасно"), icon: ShieldAlert }
}
const ORDER: ModRisk[] = ['danger', 'suspicious', 'unknown', 'verified']

export function ModSecurityDialog({ id, fromStart }: { id: string; fromStart?: boolean }) {
  const close = () => useApp.getState().openDialog(null)
  const confirm = useApp((s) => s.confirm)
  const canTrust = useCan('app.settings')
  const canRemove = useCan('mods.manage', id)
  const [report, setReport] = useState<ModSecurityReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const scan = async () => {
    setReport(null)
    setError(null)
    try {
      setReport(await api.mods.securityScan(id))
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  useEffect(() => {
    void scan()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      await scan()
      useApp.setState((s) => ({ modsVersion: s.modsVersion + 1 }))
    } catch (e) {
      useApp.getState().toast('error', t("Не получилось"), errorMessage(e))
    }
  }
  const items = report ? [...report.items].sort((a, b) => ORDER.indexOf(a.risk) - ORDER.indexOf(b.risk) || a.fileName.localeCompare(b.fileName)) : []
  const count = (r: ModRisk) => items.filter((i) => i.risk === r).length
  const blocking = items.filter((i) => i.enabled && i.risk === 'danger' && !i.trusted)

  return (
    <Modal open onClose={close} width={720} icon={<ShieldCheck className="size-4" />} title={t("Проверка безопасности модов и плагинов")} subtitle={t("Сверка с Modrinth и поиск признаков известных вредоносов")}>
      <div className="space-y-3 text-[12.5px]">
        {fromStart && blocking.length > 0 && (
          <div className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-[#fecaca]">
            {t("Сервер не запущен: в файлах ниже найдены признаки вредоносного кода. Удалите их (скачайте заново с официальной страницы мода) и запустите сервер снова.")}
          </div>
        )}
        {report?.host.length ? (
          <div className="rounded-xl border border-danger/50 bg-danger/10 p-3">
            <div className="flex items-center gap-2 font-semibold text-[#fecaca]">
              <ShieldAlert className="size-4" />
              {t("Следы вредоноса на этом компьютере")}
            </div>
            {report.host.map((h) => (
              <div key={h.detail} className="mt-1 text-ink-2">{h.detail}</div>
            ))}
            <div className="mt-1.5 text-ink-3">{t("Удалите этот файл, проверьте компьютер антивирусом и смените пароли от Minecraft, Discord, браузера и почты.")}</div>
          </div>
        ) : null}

        {!report && !error && (
          <div className="flex items-center gap-2 py-6 text-ink-3">
            <Loader2 className="size-4 animate-spin" />
            {t("Проверяю каждый файл… Первая проверка больших сборок занимает до минуты.")}
          </div>
        )}
        {error && <div className="text-[#fca5a5]">{error}</div>}

        {report && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {ORDER.map((r) => (count(r) ? <Badge key={r} tone={RISK[r].tone}>{`${RISK[r].label()}: ${count(r)}`}</Badge> : null))}
              {report.modrinth === 'offline' && <span className="text-ink-3">{t("Modrinth недоступен — проверены только признаки вредоносов")}</span>}
              <Button size="sm" className="ml-auto" onClick={() => void scan()}>
                {t("Проверить снова")}
              </Button>
            </div>
            {!items.length && <div className="py-4 text-ink-3">{t("Модов и плагинов нет — проверять нечего.")}</div>}
            <div className="max-h-[52vh] space-y-1.5 overflow-y-auto pr-1">
              {items.map((i: ModSecurityItem) => {
                const R = RISK[i.risk]
                return (
                  <div key={`${i.folder}/${i.fileName}`} className="rounded-lg border border-line-soft bg-[#171a20] px-3 py-2">
                    <div className="flex items-center gap-2">
                      <R.icon className={i.risk === 'danger' ? 'size-4 text-[#fca5a5]' : i.risk === 'suspicious' ? 'size-4 text-warn' : i.risk === 'verified' ? 'size-4 text-brand' : 'size-4 text-ink-3'} />
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {i.fileName}
                        <span className="ml-1.5 text-[11px] font-normal text-ink-3">{i.folder}</span>
                      </span>
                      {i.trusted && <Badge tone="gray">{t("доверенный")}</Badge>}
                      <Badge tone={R.tone}>{R.label()}</Badge>
                    </div>
                    {i.findings.map((f) => (
                      <div key={f.detail} className={f.level === 'danger' ? 'mt-0.5 pl-6 text-[11.5px] text-[#fca5a5]' : 'mt-0.5 pl-6 text-[11.5px] text-warn'}>
                        {f.detail}
                      </div>
                    ))}
                    {i.risk === 'unknown' && <div className="mt-0.5 pl-6 text-[11.5px] text-ink-3">{t("Этого файла нет на Modrinth. Это нормально для модов с CurseForge или сайтов авторов — убедитесь, что скачали его с официальной страницы.")}</div>}
                    {(i.risk === 'danger' || i.risk === 'suspicious') && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5 pl-6">
                        {canRemove && (
                          <Button
                            size="sm"
                            variant="danger"
                            icon={<Trash2 className="size-3.5" />}
                            onClick={async () => {
                              const r = await confirm({ title: t("Удалить {0}?", i.fileName), message: t("Файл удаляется из папки сервера. Если мод нужен, скачайте его заново с официальной страницы."), confirmLabel: t("Удалить"), danger: true })
                              if (r.ok) await act(() => api.mods.remove(id, i.folder as 'mods' | 'plugins', i.fileName))
                            }}
                          >
                            {t("Удалить файл")}
                          </Button>
                        )}
                        {canTrust && (
                          <Button
                            size="sm"
                            onClick={async () => {
                              if (!i.trusted) {
                                const r = await confirm({
                                  title: t("Доверять файлу {0}?", i.fileName),
                                  message: i.risk === 'danger' ? t("В этом файле найдены признаки известного вредоносного кода. Если доверять ему, сервер будет запускаться вместе с ним — это может стоить паролей и данных на этом компьютере. Делайте это, только если точно знаете, что это ложное срабатывание.") : t("Сервер будет запускаться с этим файлом без предупреждений."),
                                  confirmLabel: t("Доверять"),
                                  danger: i.risk === 'danger'
                                })
                                if (!r.ok) return
                              }
                              await act(() => api.mods.trustJar(id, i.sha1, !i.trusted))
                            }}
                          >
                            {i.trusted ? t("Не доверять") : t("Доверять")}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <p className="text-[11px] text-ink-3">{t("Это не антивирус: проверка находит известные заражения и показывает файлы неизвестного происхождения. Скачивайте моды только с Modrinth, CurseForge и официальных страниц авторов.")}</p>
          </>
        )}
      </div>
    </Modal>
  )
}
