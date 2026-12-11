// Real-time server console: colored log levels, filters, search highlight, command input with history.
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDownToLine, ChevronRight, Copy, Eraser, Search } from 'lucide-react'
import { clsx } from 'clsx'
import type { LogLevel, LogLine } from '@shared/types'
import { COMMON_COMMANDS } from '@shared/minecraft'
import { api } from '../api'
import { run, useApp } from '../store'
import { IconButton, Segmented } from './ui'
import { copyText, readStore, writeStore } from '../lib/storage'
import { t } from '@shared/i18n'

const LEVEL_CLASS: Record<LogLevel, string> = {
  info: 'text-[#c9ced6]',
  warn: 'text-[#facc15]',
  error: 'text-[#f87171]',
  debug: 'text-ink-3',
  command: 'text-[#4ade80]',
  system: 'text-[#60a5fa]',
  chat: 'text-[#d8b4fe]'
}

type Filter = 'all' | 'info' | 'warn' | 'error' | 'chat' | 'players' | 'commands'
const PLAYER_RE = /joined the game|left the game|logged in with entity|lost connection|UUID of player/

function matches(line: LogLine, f: Filter): boolean {
  switch (f) {
    case 'all':
      return true
    case 'info':
      return line.level === 'info'
    case 'warn':
      return line.level === 'warn'
    case 'error':
      return line.level === 'error'
    case 'chat':
      return line.level === 'chat'
    case 'players':
      return PLAYER_RE.test(line.text)
    case 'commands':
      return line.level === 'command' || /issued server command/.test(line.text)
  }
}

function highlight(text: string, q: string): ReactNode {
  if (!q) return text
  const lower = text.toLowerCase()
  const parts: ReactNode[] = []
  let i = 0
  let k = 0
  for (;;) {
    const j = lower.indexOf(q, i)
    if (j < 0) break
    parts.push(text.slice(i, j))
    parts.push(
      <mark key={k++} className="rounded-sm bg-warn/30 text-inherit">
        {text.slice(j, j + q.length)}
      </mark>
    )
    i = j + q.length
  }
  parts.push(text.slice(i))
  return parts
}

const Line = memo(function Line({ line, q }: { line: LogLine; q: string }) {
  const idx = line.text.startsWith('[') ? line.text.indexOf(']: ') : -1
  const prefix = idx > 0 ? line.text.slice(0, idx + 2) : ''
  const msg = idx > 0 ? line.text.slice(idx + 2) : line.text
  return (
    <div className={clsx('px-3 whitespace-pre-wrap break-all hover:bg-white/[0.025]', LEVEL_CLASS[line.level])} style={{ contentVisibility: 'auto', containIntrinsicSize: '18px' }}>
      {prefix && <span className="text-ink-3/80">{highlight(prefix, q)}</span>}
      {highlight(msg, q)}
    </div>
  )
})

function historyKey(id: string) {
  return `cc:history:${id}`
}

export function CommandInput({ serverId, compact }: { serverId: string; compact?: boolean }) {
  const [value, setValue] = useState('')
  const [hIndex, setHIndex] = useState(-1)
  const players = useApp((s) => s.players[serverId])
  const running = useApp((s) => {
    const st = s.servers.find((x) => x.config.id === serverId)?.state.status
    return st === 'online' || st === 'starting' || st === 'stopping'
  })
  const history = (): string[] => JSON.parse(readStore(historyKey(serverId)) ?? '[]')

  const send = async () => {
    const cmd = value.trim()
    if (!cmd) return
    const h = history().filter((x) => x !== cmd)
    h.unshift(cmd)
    writeStore(historyKey(serverId), JSON.stringify(h.slice(0, 100)))
    setValue('')
    setHIndex(-1)
    const r = await run(() => api.servers.sendCommand(serverId, cmd))
    if (r && !r.ok && r.error) useApp.getState().toast('warning', t("Команда не отправлена"), r.error)
  }

  const complete = () => {
    const words = value.split(' ')
    const last = words[words.length - 1].toLowerCase()
    if (words.length === 1) {
      const hit = COMMON_COMMANDS.find((c) => c.startsWith(value.replace(/^\//, '')) && c !== value)
      if (hit) setValue(hit)
      return
    }
    const names = (players ?? []).filter((p) => p.online).map((p) => p.name)
    const hit = names.find((n) => n.toLowerCase().startsWith(last))
    if (hit) setValue([...words.slice(0, -1), hit].join(' ') + ' ')
  }

  return (
    <div className={clsx('flex items-center gap-2 border-t border-line-soft bg-[#121419] px-3', compact ? 'h-9' : 'h-11')}>
      <ChevronRight className="size-4 text-brand" />
      <input
        value={value}
        disabled={!running}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void send()
          else if (e.key === 'Tab') {
            e.preventDefault()
            complete()
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            const h = history()
            const i = Math.min(h.length - 1, hIndex + 1)
            if (h[i] !== undefined) {
              setHIndex(i)
              setValue(h[i])
            }
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            const h = history()
            const i = hIndex - 1
            setHIndex(Math.max(-1, i))
            setValue(i >= 0 ? h[i] : '')
          }
        }}
        placeholder={running ? t("Введите команду (без /) — Tab: автодополнение, ↑↓: история") : t("Сервер остановлен")}
        className="console-text h-full flex-1 bg-transparent text-ink placeholder:text-ink-3 focus:outline-none disabled:opacity-50"
      />
    </div>
  )
}

export function ConsoleView({ serverId, compact = false, maxLines }: { serverId: string; compact?: boolean; maxLines?: number }) {
  const logs = useApp((s) => s.logs[serverId])
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [follow, setFollow] = useState(true)
  const scroller = useRef<HTMLDivElement>(null)
  const q = query.trim().toLowerCase()

  const lines = useMemo(() => {
    let list = logs ?? []
    if (!compact) list = list.filter((l) => matches(l, filter) && (!q || l.text.toLowerCase().includes(q)))
    return maxLines ? list.slice(-maxLines) : list
  }, [logs, filter, q, compact, maxLines])

  const counts = useMemo(() => {
    const c = { warn: 0, error: 0 }
    for (const l of logs ?? []) {
      if (l.level === 'warn') c.warn++
      else if (l.level === 'error') c.error++
    }
    return c
  }, [logs])

  useEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [lines, follow])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!compact && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line-soft px-3 py-2">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-3" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Поиск: ник, ошибка, команда…")}
              className="h-8 w-full rounded-lg border border-line bg-[#14171c] pr-2 pl-8 text-[12.5px] focus:border-brand/60 focus:outline-none"
            />
          </div>
          <Segmented<Filter>
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t("Все") },
              { value: 'info', label: 'INFO' },
              { value: 'warn', label: 'WARN', count: counts.warn },
              { value: 'error', label: 'ERROR', count: counts.error },
              { value: 'chat', label: t("Чат") },
              { value: 'players', label: t("Игроки") },
              { value: 'commands', label: t("Команды") }
            ]}
          />
          <div className="flex-1" />
          <IconButton title={follow ? t("Автопрокрутка включена") : t("Автопрокрутка на паузе")} active={follow} onClick={() => setFollow((f) => !f)}>
            <ArrowDownToLine className="size-4" />
          </IconButton>
          <IconButton
            title={t("Скопировать видимые строки")}
            onClick={() => {
              copyText(lines.map((l) => l.text).join('\n'))
              useApp.getState().toast('success', t("Скопировано строк: {0}", lines.length))
            }}
          >
            <Copy className="size-4" />
          </IconButton>
          <IconButton
            title={t("Очистить консоль")}
            onClick={async () => {
              await api.servers.clearLogs(serverId)
              useApp.setState((s) => ({ logs: { ...s.logs, [serverId]: [] } }))
            }}
          >
            <Eraser className="size-4" />
          </IconButton>
        </div>
      )}
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
          if (atBottom !== follow) setFollow(atBottom)
        }}
        className={clsx('console-text min-h-0 flex-1 overflow-y-auto bg-[#0f1114] py-2', compact && 'text-[11.5px]')}
      >
        {lines.length === 0 ? (
          <div className="px-3 text-ink-3">{logs?.length ? t("Нет строк, подходящих под фильтр.") : t("Консоль пуста. Запустите сервер, чтобы увидеть вывод.")}</div>
        ) : (
          lines.map((l) => <Line key={l.id} line={l} q={q} />)
        )}
      </div>
      <CommandInput serverId={serverId} compact={compact} />
    </div>
  )
}
