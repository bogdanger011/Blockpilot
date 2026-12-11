// Mod & plugin catalog: Modrinth, Hangar (PaperMC) and SpigotMC — collections, categories, sorting, paging, one-click install.
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, ExternalLink, Search, Sparkles, Store } from 'lucide-react'
import type { CatalogCollection, CatalogHit, CatalogQuery, CatalogSource } from '@shared/types'
import { isModdedServer, isPluginServer } from '@shared/minecraft'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { compact } from '../lib/format'
import { Button, EmptyState, Input, Modal, Segmented, Select, Spinner, cx } from '../components/ui'
import { t } from '@shared/i18n'

const CATEGORY_LABEL: Record<string, string> = {
  optimization: t("Оптимизация"),
  adventure: t("Приключения"),
  magic: t("Магия"),
  technology: t("Техника"),
  worldgen: t("Генерация мира"),
  mobs: t("Мобы"),
  equipment: t("Снаряжение"),
  food: t("Еда"),
  decoration: t("Декор"),
  storage: t("Хранение"),
  transportation: t("Транспорт"),
  'game-mechanics': t("Механики"),
  economy: t("Экономика"),
  management: t("Администрирование"),
  social: t("Общение"),
  utility: t("Утилиты"),
  library: t("Библиотеки"),
  admin_tools: t("Администрирование"),
  gameplay: t("Геймплей"),
  protection: t("Защита"),
  world_management: t("Миры"),
  chat: t("Чат"),
  games: t("Мини-игры"),
  role_playing: t("Ролевые"),
  misc: t("Разное"),
  'adventure-and-rpg': t("Приключения и RPG"),
  'world-gen': t("Генерация мира"),
  'armor-weapons-tools': t("Оружие и броня"),
  'server-utility': t("Для сервера"),
  'map-information': t("Карты и информация"),
  'library-api': t("Библиотеки"),
  performance: t("Оптимизация"),
  cosmetic: t("Косметика"),
  'player-transport': t("Транспорт"),
  'education': t("Обучение")
}

const SOURCE_LABEL: Record<CatalogSource, string> = { modrinth: 'Modrinth', curseforge: 'CurseForge', hangar: 'Hangar (Paper)', spigot: 'SpigotMC' }

/** CurseForge categories come as slugs: "armor-weapons-tools" → "Armor weapons tools" when there is no translation. */
const prettySlug = (s: string) => (s.charAt(0).toUpperCase() + s.slice(1)).replace(/[-_]+/g, ' ')

export function ModrinthDialog({ serverId, onClose, onInstalled }: { serverId: string; onClose: () => void; onInstalled: () => void }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  const toast = useApp((s) => s.toast)
  const plugins = server ? isPluginServer(server.config.type) : false
  /** Vanilla (and unknown cores) run neither mods nor plugins: explain instead of searching. */
  const unsupported = !!server && !plugins && !isModdedServer(server.config.type)
  const [sources, setSources] = useState<CatalogSource[]>(['modrinth'])
  const [categories, setCategories] = useState<Record<CatalogSource, string[]>>({ modrinth: [], curseforge: [], hangar: [], spigot: [] })
  const [source, setSource] = useState<CatalogSource>('modrinth')
  const [q, setQ] = useState('')
  const [category, setCategory] = useState<string>('')
  const [sort, setSort] = useState<CatalogQuery['sort']>('relevance')
  const [hits, setHits] = useState<CatalogHit[] | null>(null)
  const [total, setTotal] = useState(0)
  const [featured, setFeatured] = useState<CatalogCollection[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [installing, setInstalling] = useState<string | null>(null)
  const [installed, setInstalled] = useState<Set<string>>(new Set())
  const req = useRef(0)

  useEffect(() => {
    if (unsupported) return
    void api.mods.catalogInfo(serverId).then((i) => {
      setSources(i.sources.length ? i.sources : ['modrinth'])
      setCategories(i.categories)
    })
    void api.mods.featured(serverId).then(setFeatured, () => setFeatured([]))
  }, [serverId])

  const load = async (offset: number) => {
    if (unsupported) return
    const my = ++req.current
    setLoading(true)
    setError('')
    try {
      const page = await api.mods.searchCatalog(serverId, { source, query: q, category: category || undefined, sort, offset })
      if (my !== req.current) return
      setHits((prev) => (offset > 0 && prev ? [...prev, ...page.hits] : page.hits))
      setTotal(page.total)
    } catch (e) {
      if (my === req.current) setError(errorMessage(e))
    } finally {
      if (my === req.current) setLoading(false)
    }
  }
  useEffect(() => {
    const h = setTimeout(() => void load(0), q ? 350 : 0)
    return () => clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, category, sort, source])

  const showFeatured = source === 'modrinth' && !q && !category && sort === 'relevance' && (featured?.length ?? 0) > 0
  const cats = categories[source] ?? []
  const key = (h: CatalogHit) => `${h.source}:${h.id}`

  const install = async (h: CatalogHit) => {
    setInstalling(key(h))
    try {
      const files = await api.mods.installCatalog(serverId, h.source, h.id)
      setInstalled((s) => new Set(s).add(key(h)))
      toast('success', t("{0} установлен", h.title), files.length > 1 ? t("Вместе с зависимостями: {0}", files.slice(1).join(', ')) : t("Изменения применятся после перезапуска сервера."))
      onInstalled()
    } catch (e) {
      toast('error', t("Не установлено"), errorMessage(e).replace(/^\[[A-Z_]+\]\s*/, ''))
    } finally {
      setInstalling(null)
    }
  }

  const Row = ({ h }: { h: CatalogHit }) => {
    const done = h.installed || installed.has(key(h))
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line-soft bg-[#171a20] p-2.5 transition-colors hover:border-line">
        {h.iconUrl ? <img src={h.iconUrl} className="size-10 shrink-0 rounded-lg bg-elevated object-cover" alt="" loading="lazy" /> : <div className="size-10 shrink-0 rounded-lg bg-elevated" />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold">{h.title}</span>
            {h.author && <span className="shrink-0 text-[11px] text-ink-3">by {h.author}</span>}
            {h.compatible === false && (
              <span className="flex shrink-0 items-center gap-1 text-[10.5px] text-warn" title={t("Автор не отметил поддержку этой версии Minecraft — может не заработать")}>
                <AlertTriangle className="size-3" /> {t("не проверен на {0}", server?.config.version ?? '')}
              </span>
            )}
          </div>
          <div className="truncate text-[11.5px] text-ink-3">{h.description}</div>
          <div className="mt-0.5 truncate text-[10.5px] text-ink-3">
            <Download className="mr-0.5 inline size-3" />
            {compact(h.downloads)}
            {h.categories.length > 0 && ` · ${h.categories.slice(0, 3).map((c) => CATEGORY_LABEL[c] ?? prettySlug(c)).join(', ')}`}
            {h.note && <span className="text-warn"> · {h.note}</span>}
          </div>
        </div>
        <button className="rounded-md p-1.5 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Открыть страницу")} onClick={() => void api.app.openExternal(h.url)}>
          <ExternalLink className="size-4" />
        </button>
        {done ? (
          <Button size="sm" disabled icon={<Check className="size-3.5" />}>
            {t("Установлен")}
          </Button>
        ) : h.installable ? (
          <Button size="sm" variant="primary" icon={<Download className="size-3.5" />} loading={installing === key(h)} disabled={!!installing} onClick={() => void install(h)}>
            {t("Установить")}
          </Button>
        ) : (
          <Button size="sm" icon={<ExternalLink className="size-3.5" />} onClick={() => void api.app.openExternal(h.url)}>
            {t("На сайте")}
          </Button>
        )}
      </div>
    )
  }

  const sourceOptions = useMemo(() => sources.map((s) => ({ value: s, label: SOURCE_LABEL[s] })), [sources])

  return (
    <Modal
      open
      onClose={onClose}
      width={820}
      icon={<Store className="size-4" />}
      title={plugins ? t("Каталог плагинов") : t("Каталог модов")}
      subtitle={t("{0} {1} · показываются только совместимые · зависимости ставятся автоматически", server?.config.type ?? '', server?.config.version ?? '')}
    >
      {unsupported ? (
        <div className="h-[300px]">
          <EmptyState
            icon={<Store className="size-5" />}
            title={t("На Vanilla моды и плагины не ставятся")}
            text={t("Чистый Minecraft-сервер не умеет загружать моды. Создайте сервер Fabric или NeoForge (для модов) либо Paper (для плагинов) той же версии, а мир перенесите кнопкой «Перенос мира».")}
          />
        </div>
      ) : (
      <>
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        {sources.length > 1 && (
          <Segmented<CatalogSource>
            value={source}
            onChange={(s) => {
              setSource(s)
              setCategory('')
              setHits(null)
            }}
            options={sourceOptions}
          />
        )}
        {!sources.includes('curseforge') && (
          <button
            className="shrink-0 rounded-lg border border-dashed border-line px-2.5 py-1.5 text-[11.5px] text-ink-3 hover:text-ink-2"
            title={t("Добавьте бесплатный ключ CurseForge в настройках — появится ещё один каталог")}
            onClick={() => {
              onClose()
              useApp.getState().openDialog({ kind: 'app-settings' })
            }}
          >
            + CurseForge
          </button>
        )}
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" />
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={plugins ? t("Поиск: LuckPerms, EssentialsX, WorldGuard, Geyser…") : t("Поиск: Create, Lithium, Waystones, Farmer's Delight…")}
            className="h-9 pl-8"
          />
        </div>
        <Select value={sort} onChange={(e) => setSort(e.target.value as CatalogQuery['sort'])} className="h-9 w-40">
          <option value="relevance">{q ? t("По совпадению") : t("Популярные")}</option>
          <option value="downloads">{t("По скачиваниям")}</option>
          <option value="updated">{t("Недавно обновлённые")}</option>
          <option value="newest">{t("Новые")}</option>
        </Select>
      </div>
      {cats.length > 0 && (
        <div className="mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
          {['', ...cats].map((c) => (
            <button
              key={c || 'all'}
              onClick={() => setCategory(c)}
              className={cx('shrink-0 rounded-full border px-2.5 py-1 text-[11.5px] transition-colors', category === c ? 'border-brand/50 bg-brand/15 text-ink' : 'border-line-soft text-ink-3 hover:text-ink-2')}
            >
              {c ? (CATEGORY_LABEL[c] ?? prettySlug(c)) : t("Все")}
            </button>
          ))}
        </div>
      )}
      <div className="h-[460px] overflow-y-auto pr-1">
        {error ? (
          <EmptyState icon={<AlertTriangle className="size-5" />} title={t("Каталог недоступен")} text={error} />
        ) : (
          <div className="space-y-4">
            {showFeatured &&
              featured!.map((c) => (
                <div key={c.id}>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-ink-2">
                    <Sparkles className="size-3.5 text-brand" /> {c.title}
                  </div>
                  <div className="space-y-1.5">
                    {c.hits.map((h) => (
                      <Row key={key(h)} h={h} />
                    ))}
                  </div>
                </div>
              ))}
            <div>
              {showFeatured && <div className="mb-1.5 text-[12px] font-semibold text-ink-2">{t("Популярное на Modrinth")}</div>}
              {loading && !hits ? (
                <div className="flex h-40 items-center justify-center">
                  <Spinner />
                </div>
              ) : hits && hits.length === 0 ? (
                <EmptyState icon={<Search className="size-5" />} title={t("Ничего не найдено")} text={t("Попробуйте другой запрос или источник. Учитываются загрузчик и версия Minecraft сервера.")} />
              ) : (
                <div className="space-y-1.5">
                  {hits?.map((h) => (
                    <Row key={key(h)} h={h} />
                  ))}
                </div>
              )}
              {hits && hits.length > 0 && hits.length < total && (
                <div className="mt-3 flex justify-center">
                  <Button loading={loading} onClick={() => void load(hits.length)}>
                    {t("Показать ещё")}
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      </>
      )}
    </Modal>
  )
}
