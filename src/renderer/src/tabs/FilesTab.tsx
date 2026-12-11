// Simple explorer for the server folder + built-in text editor (Ctrl+S to save).
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  ChevronRight,
  ExternalLink,
  File,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  X
} from 'lucide-react'
import type { FileContent, FileEntry } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { formatBytes, timeAgo } from '../lib/format'
import { Button, Card, EmptyState, IconButton, Input, Modal, Spinner, cx } from '../components/ui'
import { t } from '@shared/i18n'

function iconFor(e: FileEntry) {
  if (e.isDirectory) return <Folder className="size-4 text-[#eab308]" />
  if (/\.(json|json5|mcmeta)$/i.test(e.name)) return <FileJson className="size-4 text-[#60a5fa]" />
  if (/\.(properties|toml|ya?ml|cfg|conf|ini|txt|log)$/i.test(e.name)) return <FileText className="size-4 text-ink-2" />
  if (/\.(js|ts|sh|bat|cmd|mcfunction)$/i.test(e.name)) return <FileCode2 className="size-4 text-[#4ade80]" />
  if (/\.jar$/i.test(e.name)) return <File className="size-4 text-[#f97316]" />
  return <File className="size-4 text-ink-3" />
}

const QUICK = ['server.properties', 'eula.txt', 'world', 'mods', 'plugins', 'config', 'logs']

function NameDialog({ title, initial, onSubmit, onClose }: { title: string; initial: string; onSubmit: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(initial)
  return (
    <Modal
      open
      onClose={onClose}
      width={420}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("Отмена")}
          </Button>
          <Button variant="primary" disabled={!v.trim()} onClick={() => onSubmit(v.trim())}>
            OK
          </Button>
        </>
      }
    >
      <Input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && v.trim() && onSubmit(v.trim())} />
    </Modal>
  )
}

export function FilesTab({ serverId }: { serverId: string }) {
  const [cwd, setCwd] = useState('')
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<FileContent | null>(null)
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [dialog, setDialog] = useState<{ kind: 'mkdir' | 'file' | 'rename'; entry?: FileEntry } | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const confirm = useApp((s) => s.confirm)
  const toast = useApp((s) => s.toast)
  const gutter = useRef<HTMLDivElement>(null)
  const dirty = open !== null && text !== open.content

  const load = async (dir = cwd) => {
    setLoading(true)
    const r = await run(() => api.files.list(serverId, dir))
    setLoading(false)
    if (r) setEntries(r)
  }
  useEffect(() => {
    setCwd('')
    setOpen(null)
  }, [serverId])
  useEffect(() => {
    void load(cwd)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, serverId])

  const openFile = async (path: string) => {
    if (dirty && !(await confirm({ title: t("Несохранённые изменения"), message: t("Закрыть файл без сохранения?"), confirmLabel: t("Закрыть") })).ok) return
    const r = await run(() => api.files.read(serverId, path))
    if (r) {
      setOpen(r)
      setText(r.content)
    }
  }
  const save = async () => {
    if (!open || !dirty) return
    setSaving(true)
    const ok = await run(() => api.files.write(serverId, open.path, text).then(() => true))
    setSaving(false)
    if (ok) {
      setOpen({ ...open, content: text })
      toast('success', t("Файл сохранён"), open.path)
      if (open.path === 'server.properties') toast('info', t("Изменения в server.properties"), t("Вступят в силу после перезапуска сервера."))
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const crumbs = useMemo(() => (cwd ? cwd.split('/') : []), [cwd])
  const lines = useMemo(() => text.split('\n').length, [text])

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(340px,0.9fr)_minmax(0,1.4fr)] gap-4">
      <Card
        icon={<HardDrive className="size-4" />}
        title={t("Файловый менеджер")}
        subtitle={t("Папка сервера")}
        actions={
          <>
            <IconButton title={t("Новая папка")} onClick={() => setDialog({ kind: 'mkdir' })}>
              <FolderPlus className="size-4" />
            </IconButton>
            <IconButton title={t("Новый файл")} onClick={() => setDialog({ kind: 'file' })}>
              <FilePlus2 className="size-4" />
            </IconButton>
            <IconButton title={t("Обновить")} onClick={() => void load()}>
              {loading ? <Spinner /> : <RefreshCw className="size-4" />}
            </IconButton>
            {!api.isWeb && (
            <IconButton title={t("Открыть в проводнике")} onClick={() => void run(() => api.files.reveal(serverId, cwd || '.'))}>
              <FolderOpen className="size-4" />
            </IconButton>
            )}
          </>
        }
      >
        <div className="flex h-full flex-col">
          <div className="flex flex-wrap gap-1.5 border-b border-line-soft px-3 py-2">
            {QUICK.map((q) => (
              <button
                key={q}
                onClick={() => {
                  if (q.includes('.')) void openFile(q)
                  else setCwd(q)
                }}
                className="rounded-md border border-line bg-elevated px-2 py-0.5 text-[11.5px] text-ink-2 hover:text-ink"
              >
                {q}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 px-3 py-2 text-[12px]">
            <IconButton title={t("Вверх")} className="size-7" disabled={!cwd} onClick={() => setCwd(crumbs.slice(0, -1).join('/'))}>
              <ArrowUp className="size-3.5" />
            </IconButton>
            <button className="rounded px-1.5 py-0.5 text-ink-2 hover:bg-elevated hover:text-ink" onClick={() => setCwd('')}>
              /
            </button>
            {crumbs.map((c, i) => (
              <span key={i} className="flex items-center gap-1">
                <ChevronRight className="size-3 text-ink-3" />
                <button className="rounded px-1.5 py-0.5 text-ink-2 hover:bg-elevated hover:text-ink" onClick={() => setCwd(crumbs.slice(0, i + 1).join('/'))}>
                  {c}
                </button>
              </span>
            ))}
          </div>
          <div
            className={cx('relative min-h-0 flex-1 overflow-y-auto px-2 pb-2', dragOver && 'bg-brand/5')}
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={async (e) => {
              e.preventDefault()
              e.stopPropagation()
              setDragOver(false)
              const paths = (await run(() => api.uploadFiles([...e.dataTransfer.files]))) ?? []
              if (!paths.length) return
              const n = await run(() => api.files.importFiles(serverId, cwd, paths))
              if (n) toast('success', t("Скопировано: {0}", n), t("в /{0}", cwd))
              void load()
            }}
          >
            {dragOver && (
              <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-brand/60 bg-brand/5 text-[12.5px] font-semibold text-brand">
                {t("Отпустите, чтобы скопировать в /")}{cwd}
              </div>
            )}
            {entries?.length === 0 && <div className="p-6 text-center text-[12px] text-ink-3">{t("Папка пуста")}</div>}
            {entries?.map((e) => (
              <div
                key={e.path}
                onDoubleClick={() => (e.isDirectory ? setCwd(e.path) : void openFile(e.path))}
                onClick={() => (e.isDirectory ? setCwd(e.path) : void openFile(e.path))}
                className={cx(
                  'group flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-[12.5px] hover:bg-white/[0.04]',
                  open?.path === e.path && 'bg-elevated'
                )}
              >
                {iconFor(e)}
                <span className="min-w-0 flex-1 truncate">{e.name}</span>
                <span className="w-16 text-right text-[11px] text-ink-3 tabular-nums">{e.isDirectory ? '' : formatBytes(e.size)}</span>
                <span className="w-24 text-right text-[11px] text-ink-3">{timeAgo(e.modifiedAt)}</span>
                <span className="flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100" onClick={(ev) => ev.stopPropagation()}>
                  <button className="rounded p-1 text-ink-3 hover:bg-hover hover:text-ink" title={t("Переименовать")} onClick={() => setDialog({ kind: 'rename', entry: e })}>
                    <Pencil className="size-3.5" />
                  </button>
                  <button className="rounded p-1 text-ink-3 hover:bg-hover hover:text-ink" title={t("Показать в проводнике")} onClick={() => void run(() => api.files.reveal(serverId, e.path))}>
                    <ExternalLink className="size-3.5" />
                  </button>
                  <button
                    className="rounded p-1 text-ink-3 hover:bg-danger/20 hover:text-[#fca5a5]"
                    title={t("Удалить (в корзину)")}
                    onClick={async () => {
                      const r = await confirm({ title: t("Удалить {0}?", e.name), message: t("Будет перемещено в корзину."), danger: true, confirmLabel: t("Удалить") })
                      if (r.ok) {
                        await run(() => api.files.remove(serverId, e.path), t("Удалено"))
                        if (open?.path === e.path) setOpen(null)
                        void load()
                      }
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Card
        icon={<FileText className="size-4" />}
        title={open ? open.path : t("Редактор")}
        subtitle={open ? `${formatBytes(open.size)}${dirty ? t(" · изменён") : ''}` : t("Выберите текстовый файл слева")}
        actions={
          open && (
            <>
              <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => void run(() => api.files.openExternal(serverId, open.path))}>
                {t("Внешний редактор")}
              </Button>
              <Button size="sm" variant="primary" disabled={!dirty} loading={saving} icon={<Save className="size-3.5" />} onClick={() => void save()}>
                {t("Сохранить")}
              </Button>
              <IconButton title={t("Закрыть")} className="size-7" onClick={() => setOpen(null)}>
                <X className="size-3.5" />
              </IconButton>
            </>
          )
        }
        bodyClassName="overflow-hidden rounded-b-xl"
      >
        {!open ? (
          <EmptyState icon={<FileText className="size-5" />} title={t("Файл не открыт")} text={t("Нажмите на server.properties, eula.txt или любой конфиг, чтобы отредактировать его.")} />
        ) : open.binary || open.tooLarge ? (
          <EmptyState
            icon={<File className="size-5" />}
            title={open.binary ? t("Бинарный файл") : t("Файл слишком большой")}
            text={t("Его нельзя редактировать во встроенном редакторе.")}
            action={<Button onClick={() => void run(() => api.files.openExternal(serverId, open.path))}>{t("Открыть во внешней программе")}</Button>}
          />
        ) : (
          <div className="flex h-full bg-[#0f1114]">
            <div ref={gutter} className="console-text w-12 shrink-0 overflow-hidden border-r border-line-soft py-2 pr-2 text-right text-ink-3/70 select-none">
              {Array.from({ length: lines }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <textarea
              value={text}
              spellCheck={false}
              onChange={(e) => setText(e.target.value)}
              onScroll={(e) => gutter.current && (gutter.current.scrollTop = e.currentTarget.scrollTop)}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault()
                  const el = e.currentTarget
                  const s = el.selectionStart
                  setText(text.slice(0, s) + '  ' + text.slice(el.selectionEnd))
                  requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2))
                }
              }}
              className="console-text h-full flex-1 resize-none bg-transparent px-3 py-2 whitespace-pre text-[#d6dae0] focus:outline-none"
            />
          </div>
        )}
      </Card>

      {dialog && (
        <NameDialog
          title={dialog.kind === 'mkdir' ? t("Новая папка") : dialog.kind === 'file' ? t("Новый файл") : t("Переименовать {0}", dialog.entry?.name)}
          initial={dialog.kind === 'rename' ? (dialog.entry?.name ?? '') : ''}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const rel = cwd ? `${cwd}/${name}` : name
            if (dialog.kind === 'mkdir') await run(() => api.files.mkdir(serverId, rel))
            else if (dialog.kind === 'file') {
              await run(() => api.files.createFile(serverId, rel))
              void openFile(rel)
            } else if (dialog.entry) await run(() => api.files.rename(serverId, dialog.entry!.path, name))
            setDialog(null)
            void load()
          }}
        />
      )}
    </div>
  )
}
