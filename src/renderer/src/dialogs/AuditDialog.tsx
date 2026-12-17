// The journal of actions: who (app, 24/7 panel, Telegram, system) did what, on which server, with what
// result. Filters, search, a period, details of an entry, export to JSON/CSV and clearing old entries.
import { useEffect, useMemo, useState } from 'react'
import { Download, History, RefreshCw, Trash2 } from 'lucide-react'
import type { AuditCategory, AuditEntry, AuditFilter, AuditResult, AuditSource } from '@shared/access'
import { api } from '../api'
import { run, useApp } from '../store'
import { formatDateTime } from '../lib/format'
import { Badge, Button, Input, Modal, Select, Spinner } from '../components/ui'
import { t } from '@shared/i18n'

const CATEGORIES: [AuditCategory, () => string][] = [
  ['server', () => t("Сервер")],
  ['files', () => t("Файлы")],
  ['mods', () => t("Моды и обновления")],
  ['backups', () => t("Бэкапы")],
  ['players', () => t("Игроки")],
  ['world', () => t("Мир")],
  ['settings', () => t("Настройки")],
  ['security', () => t("Безопасность")],
  ['integrations', () => t("Интеграции")],
  ['system', () => t("Система")]
]
const SOURCES: [AuditSource, () => string][] = [
  ['local', () => t("Приложение")],
  ['web', () => t("Панель 24/7")],
  ['telegram', () => 'Telegram'],
  ['system', () => t("Система")]
]
const PERIODS: [string, () => string, number][] = [
  ['1d', () => t("За сутки"), 86_400_000],
  ['7d', () => t("За неделю"), 7 * 86_400_000],
  ['30d', () => t("За месяц"), 30 * 86_400_000],
  ['all', () => t("Всё время"), 0]
]

/** Readable names for the most common actions; anything else shows its technical name. */
function actionLabel(a: string): string {
  const L: Record<string, () => string> = {
    'servers.start': () => t("Запуск сервера"),
    'servers.stop': () => t("Остановка сервера"),
    'servers.restart': () => t("Перезапуск сервера"),
    'servers.kill': () => t("Принудительная остановка"),
    'servers.update': () => t("Изменение настроек сервера"),
    'servers.create': () => t("Создание сервера"),
    'servers.clone': () => t("Копия сервера"),
    'servers.remove': () => t("Удаление сервера"),
    'servers.sendCommand': () => t("Команда в консоль"),
    'files.write': () => t("Изменение файла"),
    'files.createFile': () => t("Создание файла"),
    'files.mkdir': () => t("Создание папки"),
    'files.remove': () => t("Удаление файла"),
    'files.rename': () => t("Переименование / перенос"),
    'files.importFiles': () => t("Загрузка файлов"),
    'backups.createManual': () => t("Ручной бэкап"),
    'backups.runAutoNow': () => t("Автобэкап сейчас"),
    'backups.restore': () => t("Восстановление бэкапа"),
    'backups.remove': () => t("Удаление бэкапа"),
    'backups.areaRollback': () => t("Откат участка"),
    'backup.finished': () => t("Бэкап завершён"),
    'backup.save-on': () => t("Сохранение мира не включилось"),
    'players.rollback': () => t("Откат игрока"),
    'players.action': () => t("Действие с игроком"),
    'server.crash': () => t("Сервер упал"),
    'server.autorestart': () => t("Автоперезапуск после падения"),
    'system.resources': () => t("Предупреждение о ресурсах"),
    'telegram.run': () => t("Запуск из Telegram"),
    'telegram.stop': () => t("Остановка из Telegram"),
    'telegram.restart': () => t("Перезапуск из Telegram"),
    'telegram.denied': () => t("Отказ: чужая команда в Telegram"),
    'auth.login': () => t("Вход в панель 24/7"),
    'app.updateSettings': () => t("Настройки BlockPilot")
  }
  if (L[a]) return L[a]()
  if (a.startsWith('mods.')) return t("Моды: {0}", a.slice(5))
  return a
}

const resultTone = (r?: AuditResult) => (r === 'failed' ? 'red' : r === 'warning' ? 'yellow' : 'green')
const resultLabel = (r?: AuditResult) => (r === 'failed' ? t("Ошибка") : r === 'warning' ? t("Внимание") : t("Успех"))

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function AuditDialog({ onClose }: { onClose: () => void }) {
  const servers = useApp((s) => s.servers)
  const confirm = useApp((s) => s.confirm)
  const toast = useApp((s) => s.toast)
  const [category, setCategory] = useState('')
  const [serverId, setServerId] = useState('')
  const [result, setResult] = useState('')
  const [source, setSource] = useState('')
  const [period, setPeriod] = useState('7d')
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<AuditEntry[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  const filter = useMemo<AuditFilter>(() => {
    const ms = PERIODS.find((p) => p[0] === period)?.[2] ?? 0
    return {
      category: (category || undefined) as AuditCategory | undefined,
      serverId: serverId || undefined,
      result: (result || undefined) as AuditResult | undefined,
      source: (source || undefined) as AuditSource | undefined,
      q: q.trim() || undefined,
      from: ms ? Date.now() - ms : undefined
    }
  }, [category, serverId, result, source, period, q])

  const load = async () => {
    setRows(null)
    setRows((await run(() => api.journal.list(filter, 500))) ?? [])
  }
  useEffect(() => {
    const h = setTimeout(() => void load(), 250)
    return () => clearTimeout(h)
  }, [filter])

  const exportAs = async (format: 'json' | 'csv') => {
    const text = await run(() => api.journal.export(format, filter))
    if (text !== undefined) download(`blockpilot-journal-${new Date().toISOString().slice(0, 10)}.${format}`, text, format === 'json' ? 'application/json' : 'text/csv')
  }

  return (
    <Modal open onClose={onClose} width={920} icon={<History className="size-4" />} title={t("Журнал действий")} subtitle={t("Что делали в BlockPilot: из приложения, панели 24/7, Telegram и автоматически")}>
      <div className="flex flex-col gap-3 text-[12.5px]">
        <div className="grid grid-cols-3 gap-2 lg:grid-cols-7">
          <Input className="col-span-2" placeholder={t("Поиск по описанию")} value={q} onChange={(e) => setQ(e.target.value)} />
          <Select value={period} onChange={(e) => setPeriod(e.target.value)}>
            {PERIODS.map(([v, l]) => (
              <option key={v} value={v}>
                {l()}
              </option>
            ))}
          </Select>
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t("Все категории")}</option>
            {CATEGORIES.map(([v, l]) => (
              <option key={v} value={v}>
                {l()}
              </option>
            ))}
          </Select>
          <Select value={serverId} onChange={(e) => setServerId(e.target.value)}>
            <option value="">{t("Все серверы")}</option>
            {servers.map((s) => (
              <option key={s.config.id} value={s.config.id}>
                {s.config.name}
              </option>
            ))}
          </Select>
          <>
            <Select value={result} onChange={(e) => setResult(e.target.value)} title={t("Результат")}>
              <option value="">{t("Итог")}</option>
              <option value="ok">{t("Успех")}</option>
              <option value="warning">{t("Внимание")}</option>
              <option value="failed">{t("Ошибка")}</option>
            </Select>
            <Select value={source} onChange={(e) => setSource(e.target.value)} title={t("Источник")}>
              <option value="">{t("Откуда")}</option>
              {SOURCES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l()}
                </option>
              ))}
            </Select>
          </>
        </div>

        <div className="max-h-[52vh] min-h-[240px] overflow-y-auto rounded-lg border border-line">
          {!rows ? (
            <div className="flex items-center gap-2 p-4 text-ink-3">
              <Spinner className="size-3.5" /> {t("Загрузка…")}
            </div>
          ) : !rows.length ? (
            <p className="p-4 text-ink-3">{t("Записей нет — измените фильтры или период.")}</p>
          ) : (
            <table className="w-full table-fixed">
              <tbody>
                {rows.map((e, i) => {
                  const key = e.id ?? `${e.at}-${i}`
                  return (
                    <tr key={key} className="cursor-pointer border-b border-line-soft align-top hover:bg-hover" onClick={() => setOpen(open === key ? null : key)}>
                      <td className="w-[150px] px-3 py-2 tabular-nums text-ink-3">{formatDateTime(e.at)}</td>
                      <td className="px-2 py-2">
                        <div className="font-medium text-ink">{actionLabel(e.action)}</div>
                        <div className="truncate text-[11.5px] text-ink-3">
                          {[e.serverName, SOURCES.find((s) => s[0] === e.source)?.[1](), e.username, e.detail].filter(Boolean).join(' · ')}
                        </div>
                        {open === key && (
                          <pre className="mt-2 overflow-x-auto rounded-md bg-input p-2 font-mono text-[11px] text-ink-2 whitespace-pre-wrap">{JSON.stringify(e, null, 2)}</pre>
                        )}
                      </td>
                      <td className="w-[100px] px-3 py-2 text-right">
                        <Badge tone={resultTone(e.result)} title={e.error}>
                          {resultLabel(e.result)}
                        </Badge>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>
            {t("Обновить")}
          </Button>
          <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => void exportAs('csv')}>
            CSV
          </Button>
          <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => void exportAs('json')}>
            JSON
          </Button>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash2 className="size-3.5" />}
            onClick={async () => {
              if (!(await confirm({ title: t("Удалить старые записи?"), message: t("Записи старше 30 дней будут удалены из журнала навсегда."), danger: true, confirmLabel: t("Удалить") })).ok) return
              const n = await run(() => api.journal.clear(30))
              if (n !== undefined) {
                toast('success', t("Удалено записей: {0}", n))
                void load()
              }
            }}
          >
            {t("Удалить старше 30 дней")}
          </Button>
        </div>
        <p className="text-[11px] text-ink-3">{t("Пароли, токены, ключи и текст команд в журнал не пишутся. Журнал занимает не больше ~15 МБ: старые записи удаляются сами.")}</p>
      </div>
    </Modal>
  )
}
