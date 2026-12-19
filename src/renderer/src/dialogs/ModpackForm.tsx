// «Сборка»: a server from a Modrinth or CurseForge modpack — pick one from a catalog or open a .mrpack / .zip file.
import { useEffect, useState } from 'react'
import { Download, FileArchive, Ghost, Package, Search, TriangleAlert } from 'lucide-react'
import { PACK_CATEGORIES, type ModpackHit, type ModpackInfo, type ModpackQuery, type ModpackSource, type ModpackVersion, type PackCategory } from '@shared/types'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { compact, formatBytes } from '../lib/format'
import { Button, Segmented, Select, Spinner, Toggle, cx } from '../components/ui'
import { CrackedFriendsField, EulaCheckbox, StepRow } from './AddServerDialog'
import { t } from '@shared/i18n'

type Choice = { kind: 'file'; path: string; info: ModpackInfo } | { kind: 'catalog'; hit: ModpackHit }

const LOADER_LABEL: Record<string, string> = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt', vanilla: 'Vanilla' }

const CATEGORY_LABEL: Record<PackCategory, () => string> = {
  horror: () => t("Хоррор"),
  adventure: () => t("Приключения"),
  tech: () => t("Техника"),
  magic: () => t("Магия"),
  hardcore: () => t("Хардкор"),
  skyblock: () => t("Скайблок"),
  light: () => t("Для слабых ПК"),
  vanilla: () => t("Ванилла+")
}
/** The versions people actually play packs on. */
const GAME_VERSIONS = ['1.21.1', '1.20.1', '1.19.2', '1.18.2', '1.16.5', '1.12.2', '1.7.10']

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
  const [category, setCategory] = useState<PackCategory | undefined>()
  const [sort, setSort] = useState<NonNullable<ModpackQuery['sort']>>('popular')
  const [gameVersion, setGameVersion] = useState('')
  const [loader, setLoader] = useState<ModpackQuery['loader'] | ''>('')
  const [hits, setHits] = useState<ModpackHit[] | null>(null)
  const [total, setTotal] = useState(0)
  const [more, setMore] = useState(false)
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

  const filters = (offset: number): ModpackQuery => ({ query: query.trim() || undefined, category, sort, gameVersion: gameVersion || undefined, loader: loader || undefined, offset })
  useEffect(() => {
    let live = true
    const h = setTimeout(() => {
      setSearchError('')
      setHits(null)
      api.servers
        .searchModpacks(filters(0), source)
        .then((page) => {
          if (!live) return
          setHits(page.hits)
          setTotal(page.total)
        })
        .catch((e) => live && setSearchError(errorMessage(e)))
    }, 300)
    return () => {
      live = false
      clearTimeout(h)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, source, category, sort, gameVersion, loader])

  const loadMore = async () => {
    if (!hits) return
    setMore(true)
    try {
      const page = await api.servers.searchModpacks(filters(hits.length), source)
      const seen = new Set(hits.map((h) => h.projectId))
      setHits([...hits, ...page.hits.filter((h) => !seen.has(h.projectId))])
      setTotal(page.total)
    } catch (e) {
      useApp.getState().toast('error', t("Не удалось загрузить ещё"), errorMessage(e))
    } finally {
      setMore(false)
    }
  }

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
          modpack: choice.kind === 'file' ? { path: choice.path } : { projectId: choice.hit.projectId, versionId: packVersions.versionId || undefined, source: choice.hit.source ?? 'modrinth', slug: choice.hit.slug }
        },
        id
      )
      useApp.getState().select(created.config.id)
      useApp.getState().setTab(startAfter && eula ? 'console' : 'dashboard')
      useApp.getState().toast('success', t("Сборка установлена"), t("Чтобы друзья зашли с теми же модами: «Обзор» → «Сборка для игроков»."))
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

      <div className="flex flex-wrap gap-1.5">
        {[undefined, ...PACK_CATEGORIES].map((c) => (
          <button
            key={c ?? 'all'}
            onClick={() => setCategory(c)}
            className={cx(
              'flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
              category === c ? 'border-brand/50 bg-brand/12 text-ink' : 'border-line-soft text-ink-2 hover:border-line hover:text-ink'
            )}
          >
            {c === 'horror' && <Ghost className="size-3" />}
            {c ? CATEGORY_LABEL[c]() : t("Все")}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
        <span>{t("Сортировка")}</span>
        <Select className="h-8 w-auto" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="popular">{t("Популярные")}</option>
          <option value="newest">{t("Новые")}</option>
          <option value="updated">{t("Обновлённые")}</option>
        </Select>
        <span>{t("Версия")}</span>
        <Select className="h-8 w-auto" value={gameVersion} onChange={(e) => setGameVersion(e.target.value)}>
          <option value="">{t("Любая")}</option>
          {GAME_VERSIONS.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </Select>
        <span>{t("Загрузчик")}</span>
        <Select className="h-8 w-auto" value={loader} onChange={(e) => setLoader(e.target.value as typeof loader)}>
          <option value="">{t("Любой")}</option>
          <option value="fabric">Fabric</option>
          <option value="forge">Forge</option>
          <option value="neoforge">NeoForge</option>
        </Select>
        {hits && <span className="ml-auto tabular-nums">{t("найдено {0}", total.toLocaleString())}</span>}
      </div>

      <div className="h-[320px] overflow-auto rounded-xl border border-line-soft p-2">
        {searchError ? (
          <div className="p-2 text-[12px] text-danger-ink">{searchError}</div>
        ) : !hits ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : hits.length === 0 ? (
          <div className="p-2 text-[12px] text-ink-3">{t("Ничего не найдено")}</div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              {hits.map((h) => {
                const active = choice?.kind === 'catalog' && choice.hit.projectId === h.projectId
                return (
                  <button
                    key={h.projectId}
                    title={h.description}
                    onClick={() => setChoice({ kind: 'catalog', hit: h })}
                    className={cx('flex min-w-0 items-start gap-2.5 rounded-lg border p-2 text-left transition-colors', active ? 'border-brand/60 bg-brand/8' : 'border-line-soft hover:border-line hover:bg-fg/[0.03]')}
                  >
                    {h.iconUrl ? <img src={h.iconUrl} alt="" loading="lazy" className="size-9 shrink-0 rounded-md" /> : <Package className="size-9 shrink-0 rounded-md bg-elevated p-2 text-ink-3" />}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-semibold">{h.title}</div>
                      <div className="truncate text-[11px] text-ink-3">{h.description}</div>
                      <div className="mt-0.5 flex items-center gap-1 truncate text-[10.5px] text-ink-3">
                        {[h.loaders.map((l) => LOADER_LABEL[l] ?? l).join('/'), h.gameVersions[0]].filter(Boolean).join(' · ')}
                        <Download className="ml-1 size-2.5 shrink-0" />
                        {compact(h.downloads)}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
            {hits.length < total && (
              <div className="mt-2 flex items-center justify-center gap-2 text-[11.5px] text-ink-3">
                {t("показано {0} из {1}", hits.length, total.toLocaleString())}
                <Button size="sm" loading={more} onClick={() => void loadMore()}>
                  {t("Показать ещё")}
                </Button>
              </div>
            )}
          </>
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
