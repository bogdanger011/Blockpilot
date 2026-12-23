// Mods & plugins: list with metadata, enable/disable toggles, delete, open folder, Modrinth updates, drag & drop.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowUpCircle, Download, FolderOpen, MoreVertical, Package, Puzzle, RefreshCw, Search, ShieldCheck, Stethoscope, Store, Trash2, Upload } from 'lucide-react'
import type { ModInfo } from '@shared/types'
import { api, errorMessage } from '../api'
import { run, useApp } from '../store'
import { formatBytes } from '../lib/format'
import { Badge, Button, Card, EmptyState, IconButton, Segmented, Spinner, Toggle, cx } from '../components/ui'
import { ModrinthDialog } from './ModrinthDialog'
import { t } from '@shared/i18n'

const LOADER_TONE = { fabric: 'yellow', quilt: 'violet', forge: 'blue', neoforge: 'red', bukkit: 'cyan', paper: 'cyan', unknown: 'gray' } as const

export function useMods(serverId: string) {
  const version = useApp((s) => s.modsVersion)
  const [mods, setMods] = useState<ModInfo[] | null>(null)
  const [loading, setLoading] = useState(false)
  const reload = useCallback(async () => {
    setLoading(true)
    const r = await run(() => api.mods.list(serverId))
    if (r) setMods(r)
    setLoading(false)
  }, [serverId])
  useEffect(() => {
    void reload()
  }, [reload, version])
  return { mods, setMods, loading, reload }
}

export async function toggleMod(serverId: string, m: ModInfo, enabled: boolean, running: boolean): Promise<void> {
  const { toast } = useApp.getState()
  try {
    await api.mods.setEnabled(serverId, m.folder, m.fileName, enabled)
    if (running) toast('info', enabled ? t("{0} включён", m.name) : t("{0} выключен", m.name), t("Изменения применятся после перезапуска сервера."))
  } catch (err) {
    toast('error', t("Не удалось переключить мод"), errorMessage(err))
  }
  useApp.setState((s) => ({ modsVersion: s.modsVersion + 1 }))
}

export function ModIcon({ mod, size = 28 }: { mod: ModInfo; size?: number }) {
  if (mod.iconDataUrl) return <img src={mod.iconDataUrl} width={size} height={size} className="pixelated shrink-0 rounded-md bg-elevated" alt="" />
  return (
    <span className="flex shrink-0 items-center justify-center rounded-md bg-elevated text-ink-3" style={{ width: size, height: size }}>
      <Package className="size-[55%]" />
    </span>
  )
}

export async function checkAndUpdateAll(serverId: string, setMods: (m: ModInfo[]) => void): Promise<void> {
  const toast = useApp.getState().toast
  const checked = await run(() => api.mods.checkUpdates(serverId))
  if (!checked) return
  setMods(checked)
  const n = checked.filter((m) => m.update).length
  if (n === 0) {
    toast('success', t("Все моды актуальны"), t("Обновления проверены через Modrinth (по SHA-1)."))
    return
  }
  const ok = await useApp.getState().confirm({
    title: t("Доступно обновлений: {0}", n),
    message: checked
      .filter((m) => m.update)
      .map((m) => `• ${m.name}: ${m.version ?? '?'} → ${m.update!.versionNumber}`)
      .join('\n'),
    confirmLabel: t("Обновить все")
  })
  if (!ok.ok) return
  const done = await run(() => api.mods.updateAll(serverId, `update-${Date.now()}`))
  if (done !== undefined) toast('success', t("Обновлено: {0}", done), t("Перезапустите сервер, чтобы применить."))
  useApp.setState((s) => ({ modsVersion: s.modsVersion + 1 }))
}

type Filter = 'all' | 'enabled' | 'disabled' | 'updates'

export function ModsTab({ serverId }: { serverId: string }) {
  const { mods, setMods, loading, reload } = useMods(serverId)
  const running = useApp((s) => s.servers.find((x) => x.config.id === serverId)?.state.status !== 'offline')
  const confirm = useApp((s) => s.confirm)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [menu, setMenu] = useState<string | null>(null)
  const [modrinth, setModrinth] = useState(false)
  const [checking, setChecking] = useState(false)

  const list = useMemo(() => {
    const query = q.trim().toLowerCase()
    return (mods ?? []).filter((m) => {
      if (filter === 'enabled' && !m.enabled) return false
      if (filter === 'disabled' && m.enabled) return false
      if (filter === 'updates' && !m.update) return false
      return !query || m.name.toLowerCase().includes(query) || m.fileName.toLowerCase().includes(query) || m.id?.includes(query)
    })
  }, [mods, q, filter])

  const all = mods ?? []
  const folders = [...new Set(all.map((m) => m.folder))]

  const pickFiles = async () => {
    const p = await api.app.selectFile(t("Выберите .jar мод или плагин"), undefined, ['jar'])
    if (!p) return
    const res = await run(() => api.mods.install(serverId, [p]))
    if (res) {
      const failed = res.filter((r) => r.status === 'failed')
      if (failed.length) useApp.getState().toast('error', t("Не установлено"), failed.map((f) => `${f.file}: ${f.error}`).join('\n'))
      else useApp.getState().toast('success', t("Установлено"), res.map((r) => r.file).join('\n'))
      void reload()
    }
  }

  return (
    <Card
      className="h-full"
      icon={<Puzzle className="size-4" />}
      title={t("Моды и плагины")}
      subtitle={t("{0} активных · {1} выключено · папки: {2}", all.filter((m) => m.enabled).length, all.filter((m) => !m.enabled).length, folders.join(', ') || 'mods/plugins')}
      actions={
        <>
          <div className="relative w-52">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-3" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("Поиск мода…")}
              className="h-8 w-full rounded-lg border border-line bg-input pr-2 pl-8 text-[12.5px] focus:border-brand/60 focus:outline-none"
            />
          </div>
          <Segmented<Filter>
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t("Все"), count: all.length },
              { value: 'enabled', label: t("Вкл") },
              { value: 'disabled', label: t("Выкл") },
              { value: 'updates', label: t("Обновления"), count: all.filter((m) => m.update).length }
            ]}
          />
          <IconButton title={t("Обновить список")} onClick={() => void reload()}>
            {loading ? <Spinner /> : <RefreshCw className="size-4" />}
          </IconButton>
          {!api.isWeb && (
          <IconButton title={t("Открыть папку в проводнике")} onClick={() => void run(() => api.mods.openFolder(serverId))}>
            <FolderOpen className="size-4" />
          </IconButton>
          )}
          {folders.includes('mods') && (
            <Button icon={<Stethoscope className="size-4" />} title={t("Найти недостающие моды и конфликты")} onClick={() => useApp.getState().openDialog({ kind: 'mods-doctor', id: serverId })}>
              <span className="max-[1400px]:hidden">{t("Проверить")}</span>
            </Button>
          )}
          <Button icon={<ShieldCheck className="size-4" />} title={t("Проверить моды и плагины на вредоносный код")} onClick={() => useApp.getState().openDialog({ kind: 'mod-security', id: serverId })}>
            <span className="max-[1400px]:hidden">{t("Безопасность")}</span>
          </Button>
          <Button icon={<Store className="size-4" />} title={t("Каталог")} onClick={() => setModrinth(true)}>
            <span className="max-[1400px]:hidden">{t("Каталог")}</span>
          </Button>
          <Button
            variant="primary"
            loading={checking}
            icon={<RefreshCw className="size-4" />}
            onClick={async () => {
              setChecking(true)
              await checkAndUpdateAll(serverId, setMods)
              setChecking(false)
            }}
          >
            Update All
          </Button>
        </>
      }
    >
      <div className="flex h-full flex-col">
        {mods && all.length === 0 ? (
          <EmptyState
            icon={<Puzzle className="size-5" />}
            title={t("Моды и плагины не установлены")}
            text={t("Перетащите .jar файлы в окно программы или найдите их на Modrinth.")}
            action={
              <Button variant="primary" icon={<Store className="size-4" />} onClick={() => setModrinth(true)}>
                {t("Открыть Modrinth")}
              </Button>
            }
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full border-separate border-spacing-0 text-left text-[12.5px]">
              <thead className="sticky top-0 z-10 bg-raised text-[11px] tracking-wide text-ink-3 uppercase">
                <tr>
                  {[t("Мод"), t("Версия"), t("Загрузчик"), t("Файл"), t("Размер"), t("Включён"), ''].map((h, i) => (
                    <th key={i} className={cx('border-b border-line px-3 py-2 font-semibold first:pl-4', i === 3 && 'max-[1280px]:hidden')}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.map((m) => {
                  const key = `${m.folder}/${m.fileName}`
                  return (
                    <tr key={key} className={cx('transition-colors hover:bg-fg/[0.03]', !m.enabled && 'opacity-60')}>
                      <td className="max-w-[360px] border-b border-line-soft px-3 py-2 pl-4">
                        <div className="flex items-center gap-2.5">
                          <ModIcon mod={m} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-semibold">
                              <span className="truncate" title={`${m.folder}/${m.fileName}`}>{m.name}</span>
                              {m.update && (
                                <Badge tone="green" title={t("Доступно {0}", m.update.versionNumber)}>
                                  <ArrowUpCircle className="size-3" /> {m.update.versionNumber}
                                </Badge>
                              )}
                            </div>
                            <div className="truncate text-[11px] text-ink-3" title={m.description}>
                              {m.description || (m.authors?.length ? `by ${m.authors.join(', ')}` : m.id ?? '')}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="border-b border-line-soft px-3 py-2 font-mono text-[11.5px] text-ink-2">{m.version ?? '—'}</td>
                      <td className="border-b border-line-soft px-3 py-2">
                        <Badge tone={LOADER_TONE[m.loader]}>{m.loader}</Badge>
                      </td>
                      <td className="max-w-[220px] truncate max-[1280px]:hidden border-b border-line-soft px-3 py-2 font-mono text-[11px] text-ink-3" title={`${m.folder}/${m.fileName}`}>
                        {m.folder}/{m.fileName}
                      </td>
                      <td className="border-b border-line-soft px-3 py-2 text-ink-2 tabular-nums">{formatBytes(m.size)}</td>
                      <td className="border-b border-line-soft px-3 py-2">
                        <Toggle checked={m.enabled} onChange={(v) => void toggleMod(serverId, m, v, running)} title={m.enabled ? t("Выключить (.disabled)") : t("Включить")} />
                      </td>
                      <td className="relative border-b border-line-soft px-3 py-2 text-right">
                        <div className="flex justify-end gap-1">
                          {m.update && (
                            <Button
                              size="sm"
                              variant="primary"
                              icon={<Download className="size-3.5" />}
                              onClick={async () => {
                                await run(() => api.mods.update(serverId, m.folder, m.fileName), t("{0} обновлён", m.name))
                                void reload()
                              }}
                            >
                              {t("Обновить@@mod")}
                            </Button>
                          )}
                          <IconButton title={t("Действия")} className="size-7" onClick={() => setMenu(menu === key ? null : key)}>
                            <MoreVertical className="size-4" />
                          </IconButton>
                        </div>
                        {menu === key && (
                          <div className="absolute top-10 right-3 z-20 w-52 rounded-lg border border-line bg-raised p-1 text-left shadow-xl animate-pop-in" onMouseLeave={() => setMenu(null)}>
                            <button
                              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] hover:bg-hover"
                              onClick={() => {
                                setMenu(null)
                                void run(() => api.mods.reveal(serverId, m.folder, m.fileName))
                              }}
                            >
                              <FolderOpen className="size-3.5" /> {t("Показать в проводнике")}
                            </button>
                            <button
                              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] text-danger-ink hover:bg-danger/15"
                              onClick={async () => {
                                setMenu(null)
                                const r = await confirm({ title: t("Удалить {0}?", m.name), message: t("Файл {0} будет перемещён в корзину.", m.fileName), danger: true, confirmLabel: t("Удалить") })
                                if (r.ok) {
                                  await run(() => api.mods.remove(serverId, m.folder, m.fileName), t("Мод удалён"))
                                  void reload()
                                }
                              }}
                            >
                              <Trash2 className="size-3.5" /> {t("Удалить")}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <DropHint onBrowse={() => void pickFiles()} onModrinth={() => setModrinth(true)} />
      </div>
      {modrinth && <ModrinthDialog serverId={serverId} onClose={() => setModrinth(false)} onInstalled={() => void reload()} />}
    </Card>
  )
}

export function DropHint({ onBrowse, onModrinth }: { onBrowse: () => void; onModrinth: () => void }) {
  return (
    <div className="m-3 flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-line-strong px-4 py-4 text-center transition-colors hover:border-brand/50">
      <div className="flex items-center gap-2 text-[13px] font-semibold">
        <Upload className="size-4 text-brand" /> {t("Добавить моды")}
      </div>
      <div className="text-[11.5px] text-ink-3">
        {t("Перетащите .jar в окно ·")} <button className="text-ink-2 underline-offset-2 hover:underline" onClick={onBrowse}>{t("выбрать файл")}</button> ·{' '}
        <button className="text-ink-2 underline-offset-2 hover:underline" onClick={onModrinth}>
          {t("каталог Modrinth")}
        </button>
      </div>
    </div>
  )
}
