// «Сборка»: a server from a Modrinth or CurseForge modpack — pick one from a catalog or open a .mrpack / .zip file.
import { useEffect, useState } from 'react'
import { Download, FileArchive, Package, Search, TriangleAlert } from 'lucide-react'
import type { ModpackHit, ModpackInfo, ModpackSource, ModpackVersion } from '@shared/types'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { compact, formatBytes } from '../lib/format'
import { Badge, Button, Segmented, Select, Spinner, Toggle, cx } from '../components/ui'
import { CrackedFriendsField, EulaCheckbox, StepRow } from './AddServerDialog'
import { t } from '@shared/i18n'

type Choice = { kind: 'file'; path: string; info: ModpackInfo } | { kind: 'catalog'; hit: ModpackHit }

const LOADER_LABEL: Record<string, string> = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt', vanilla: 'Vanilla' }

const versionLabel = (v: ModpackVersion) =>
  [v.versionNumber, `Minecraft ${v.gameVersions.join(', ')}`, v.loaders.map((l) => LOADER_LABEL[l] ?? l).join('/'), v.type === 'release' ? '' : v.type === 'beta' ? t("бета") : t("альфа")].filter(Boolean).join(' · ')

/** Versions of the picked catalog pack; the newest release is preselected. */
function useModpackVersions(projectId: string | undefined, source: ModpackSource) {
  const [versions, setVersions] = useState<ModpackVersion[] | null>(null)
  const [versionId, setVersionId] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    setVersions(null)
    setVersionId('')
    setError('')
    if (!projectId) return
    let live = true
    api.servers
      .modpackVersions(projectId, source)
      .then((list) => {
        if (!live) return
        setVersions(list)
        setVersionId((list.find((v) => v.type === 'release') ?? list[0])?.id ?? '')
      })
      .catch((e) => live && setError(errorMessage(e)))
    return () => {
      live = false
    }
  }, [projectId, source])
  return { versions, versionId, setVersionId, error }
}

export function ModpackForm({ onClose }: { onClose: () => void }) {
  const progressMap = useApp((s) => s.progress)
  const [query, setQuery] = useState('')
  const [source, setSource] = useState<ModpackSource>('modrinth')
  const [hits, setHits] = useState<ModpackHit[] | null>(null)
  const [searchError, setSearchError] = useState('')
  const [choice, setChoice] = useState<Choice | null>(null)
  const [eula, setEula] = useState(false)
  const [cracked, setCracked] = useState(false)
  const [startAfter, setStartAfter] = useState(true)
  const [taskId, setTaskId] = useState('')
  const [state, setState] = useState<'form' | 'installing' | 'error'>('form')
  const [error, setError] = useState('')
  const progress = taskId ? progressMap[taskId] : undefined
  const packVersions = useModpackVersions(choice?.kind === 'catalog' ? choice.hit.projectId : undefined, source)

  useEffect(() => {
    const h = setTimeout(() => {
      setSearchError('')
      setHits(null)
      api.servers
        .searchModpacks(query, source)
        .then(setHits)
        .catch((e) => setSearchError(errorMessage(e)))
    }, 300)
    return () => clearTimeout(h)
  }, [query, source])

  useEffect(() => {
    if (progress?.done && progress.error && state === 'installing') {
      setState('error')
      setError(progress.error)
    }
  }, [progress, state])

  const pickFile = async () => {
    const path = await api.app.selectFile(t("Выберите сборку: .mrpack (Modrinth) или .zip (CurseForge)"), undefined, ['mrpack', 'zip'])
    if (!path) return
    try {
      setChoice({ kind: 'file', path, info: await api.servers.inspectModpack(path) })
    } catch (e) {
      useApp.getState().toast('error', t("Не удалось прочитать сборку"), errorMessage(e))
    }
  }

  const install = async () => {
    if (!choice) return
    const id = `pack-${Date.now()}`
    setTaskId(id)
    setState('installing')
    setError('')
    try {
      const created = await api.servers.create(
        {
          type: 'fabric', // replaced by the pack's own core
          version: '',
          javaPath: 'auto',
          acceptEula: eula,
          autoRcon: true,
          startAfter: startAfter && eula,
          offlineMode: cracked || undefined,
          modpack: choice.kind === 'file' ? { path: choice.path } : { projectId: choice.hit.projectId, versionId: packVersions.versionId || undefined, source: choice.hit.source ?? 'modrinth' }
        },
        id
      )
      useApp.getState().select(created.config.id)
      useApp.getState().setTab(startAfter && eula ? 'console' : 'dashboard')
      useApp.getState().toast('success', t("Сборка установлена"), t("Чтобы друг зашёл с теми же модами: «Друзьям» → «Сборка для друга»."))
      onClose()
    } catch (e) {
      setState('error')
      setError(errorMessage(e).replace(/^\[[A-Z_]+\]\s*/, ''))
    }
  }

  const title = choice ? (choice.kind === 'file' ? choice.info.name : choice.hit.title) : ''

  if (state !== 'form') {
    const steps = progress?.steps ?? ['Java', t("Ядро сервера"), t("Моды сборки"), t("Настройка"), t("Запуск")]
    const cur = progress?.step ?? 0
    return (
      <div className="animate-fade-in">
        <div className="mb-3 text-[14px] font-semibold">{title}</div>
        {steps.map((s, i) => (
          <StepRow
            key={s}
            title={s}
            state={state === 'error' && i === cur ? 'error' : i < cur || progress?.done ? (state === 'error' && i >= cur ? 'pending' : 'done') : i === cur ? 'active' : 'pending'}
            phase={state === 'error' && i === cur ? error : i === cur ? progress?.phase : undefined}
            progress={i === cur ? progress?.progress : undefined}
          />
        ))}
        {state === 'error' && (
          <div className="mt-1 flex items-start gap-2 rounded-xl border border-danger/25 bg-danger/8 p-3 text-[12.5px] text-danger-ink">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1 break-words">{error || t("Установка не удалась")}</div>
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2 border-t border-line-soft pt-3">
          {state === 'error' ? (
            <Button onClick={() => setState('form')}>{t("Назад к настройкам")}</Button>
          ) : (
            <Button variant="ghost" onClick={onClose}>
              {t("Скрыть окно")}
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <Segmented<ModpackSource>
        value={source}
        onChange={(s) => {
          setSource(s)
          setChoice(null)
        }}
        options={[
          { value: 'modrinth', label: 'Modrinth' },
          { value: 'curseforge', label: 'CurseForge' }
        ]}
      />
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={source === 'curseforge' ? t("Поиск сборок на CurseForge: All the Mods, RLCraft, Better MC…") : t("Поиск сборок на Modrinth: Cobblemon, Better MC, Fabulously Optimized…")}
            className="h-9 w-full rounded-lg border border-line bg-input pr-2 pl-8 text-[12.5px] focus:border-brand/60 focus:outline-none"
          />
        </div>
        <Button icon={<FileArchive className="size-4" />} onClick={() => void pickFile()}>
          {t("Файл сборки")}
        </Button>
      </div>

      <div className="h-[290px] overflow-auto rounded-xl border border-line-soft">
        {searchError ? (
          <div className="p-4 text-[12px] text-danger-ink">{searchError}</div>
        ) : !hits ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : hits.length === 0 ? (
          <div className="p-4 text-[12px] text-ink-3">{t("Ничего не найдено")}</div>
        ) : (
          hits.map((h) => {
            const active = choice?.kind === 'catalog' && choice.hit.projectId === h.projectId
            return (
              <button
                key={h.projectId}
                onClick={() => setChoice({ kind: 'catalog', hit: h })}
                className={cx('flex w-full items-start gap-3 border-b border-line-soft px-3 py-2.5 text-left last:border-0 hover:bg-fg/[0.03]', active && 'bg-brand/8')}
              >
                {h.iconUrl ? <img src={h.iconUrl} alt="" className="size-10 shrink-0 rounded-lg" /> : <Package className="size-10 shrink-0 rounded-lg bg-elevated p-2 text-ink-3" />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-semibold">{h.title}</span>
                    {h.loaders.map((l) => (
                      <Badge key={l} tone="gray">
                        {LOADER_LABEL[l] ?? l}
                      </Badge>
                    ))}
                  </div>
                  <div className="line-clamp-2 text-[11.5px] text-ink-3">{h.description}</div>
                </div>
                <div className="shrink-0 text-right text-[11px] text-ink-3">
                  <div className="flex items-center justify-end gap-1">
                    <Download className="size-3" />
                    {compact(h.downloads)}
                  </div>
                  <div>{h.gameVersions[0]}</div>
                </div>
              </button>
            )
          })
        )}
      </div>

      {choice && (
        <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3 animate-fade-in">
          <div className="text-[13px] font-semibold">{title}</div>
          <div className="text-[11.5px] text-ink-3">
            {choice.kind === 'file'
              ? t("{0} {1} · Minecraft {2} · модов на сервер: {3} (клиентских пропущено: {4}) · {5}", LOADER_LABEL[choice.info.type] ?? choice.info.type, choice.info.loaderVersion ?? '', choice.info.mcVersion, choice.info.serverFiles, choice.info.clientOnly, formatBytes(choice.info.sizeBytes))
              : t("Ядро, версия Minecraft, Java и память подберутся под выбранную версию сборки, клиентские моды на сервер не попадут.")}
          </div>
          {choice.kind === 'catalog' && (
            <label className="block text-[12px]">
              <span className="mb-1 block text-ink-3">{t("Версия сборки")}</span>
              {packVersions.error ? (
                <span className="text-danger-ink">{packVersions.error}</span>
              ) : !packVersions.versions ? (
                <Spinner />
              ) : packVersions.versions.length === 0 ? (
                <span className="text-danger-ink">{t("У этой сборки нет версии для Fabric/Forge/NeoForge")}</span>
              ) : (
                <Select value={packVersions.versionId} onChange={(e) => packVersions.setVersionId(e.target.value)}>
                  {packVersions.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {versionLabel(v)}
                    </option>
                  ))}
                </Select>
              )}
            </label>
          )}
          <EulaCheckbox checked={eula} onChange={setEula} note={t("(нужно для запуска)")} />
          <label className="flex items-center justify-between gap-3 text-[12.5px]">
            {t("Сразу запустить")}
            <Toggle checked={startAfter} onChange={setStartAfter} />
          </label>
          <CrackedFriendsField value={cracked} onChange={setCracked} />
        </div>
      )}

      <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t("Отмена")}
        </Button>
        <Button variant="primary" icon={<Download className="size-4" />} disabled={!choice || (choice.kind === 'catalog' && !packVersions.versionId)} onClick={() => void install()}>
          {t("Установить сборку")}
        </Button>
      </div>
    </div>
  )
}
