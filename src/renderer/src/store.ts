// Global UI state (zustand) + subscription to main-process events.
import { appendLogs } from '@shared/logs'
import type { ServerTabId } from '@shared/appearance'
import type { AccessMe } from '@shared/access'
import { create } from 'zustand'
import type {
  AppInfo,
  BackupStatus,
  LogLine,
  PlayerInfo,
  ProgressEvent,
  ServerRuntimeState,
  ServerSummary,
  StatsSample,
  CloudStatus,
  ToastEvent,
  UpdateStatus, ProtectionStatus } from '@shared/types'
import { api, errorMessage } from './api'
import { readStore, writeStore } from './lib/storage'
import { t } from '@shared/i18n'

export type TabId = ServerTabId

export interface Toast extends ToastEvent {
  id: number
}

export interface ConfirmRequest {
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
  checkbox?: { label: string; defaultChecked: boolean }
  resolve: (result: { ok: boolean; checked: boolean }) => void
}

const MAX_LOGS = 3000

interface AppState {
  ready: boolean
  info: AppInfo | null
  /** Who is signed in (24/7 panel with several users) and what they may do. */
  me: AccessMe | null
  servers: ServerSummary[]
  selectedId: string | null
  tab: TabId
  logs: Record<string, LogLine[]>
  stats: Record<string, { history: StatsSample[]; memMaxMB: number }>
  players: Record<string, PlayerInfo[]>
  backupStatus: Record<string, BackupStatus>
  progress: Record<string, ProgressEvent>
  toasts: Toast[]
  confirmReq: ConfirmRequest | null
  dialog: { kind: 'add' } | { kind: 'server-settings'; id: string } | { kind: 'app-settings' } | { kind: 'eula'; id: string } | { kind: 'connect'; id: string } | { kind: 'limit' } | { kind: 'mods-doctor'; id: string; fromStart?: boolean } | { kind: 'tools'; id: string } | { kind: 'world'; id: string } | { kind: 'vps' } | { kind: 'clone'; id: string } | { kind: 'users' } | { kind: 'mod-security'; id: string; fromStart?: boolean } | null
  modsVersion: number
  backupsVersion: number
  update: UpdateStatus | null
  cloud: CloudStatus | null
  protection: ProtectionStatus | null

  init(): Promise<void>
  select(id: string): void
  setTab(tab: TabId): void
  openDialog(d: AppState['dialog']): void
  toast(kind: ToastEvent['kind'], title: string, message?: string): void
  dismissToast(id: number): void
  confirm(req: Omit<ConfirmRequest, 'resolve'>): Promise<{ ok: boolean; checked: boolean }>
  loadServerData(id: string): Promise<void>
  refreshPlayers(id: string): Promise<void>
}

let toastId = 0

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  info: null,
  me: null,
  servers: [],
  selectedId: null,
  tab: 'dashboard',
  logs: {},
  stats: {},
  players: {},
  backupStatus: {},
  progress: {},
  toasts: [],
  confirmReq: null,
  dialog: null,
  modsVersion: 0,
  backupsVersion: 0,
  update: null,
  cloud: null,
  protection: null,

  async init() {
    const [info, servers, me] = await Promise.all([api.app.getInfo(), api.servers.list(), api.access.me().catch(() => null)])
    const last = readStore('cc:selected')
    const selectedId = servers.find((s) => s.config.id === last)?.config.id ?? servers[0]?.config.id ?? null
    set({ info, servers, me, selectedId, ready: true })
    subscribe()
    if (selectedId) void get().loadServerData(selectedId)
  },

  select(id) {
    writeStore('cc:selected', id)
    set({ selectedId: id })
    void get().loadServerData(id)
  },

  setTab(tab) {
    set({ tab })
  },

  openDialog(dialog) {
    set({ dialog })
  },

  toast(kind, title, message) {
    const id = ++toastId
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, title, message }] }))
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 7000 : 4000)
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },

  confirm(req) {
    return new Promise((resolve) => {
      set({
        confirmReq: {
          ...req,
          resolve: (r) => {
            set({ confirmReq: null })
            resolve(r)
          }
        }
      })
    })
  },

  async loadServerData(id) {
    // with several users some of these may be refused (no console or backups for this person): show what is allowed
    const [logs, stats, status] = await Promise.all([
      api.servers.getLogs(id).catch(() => [] as LogLine[]),
      api.servers.getStats(id).catch(() => null),
      api.backups.status(id).catch(() => null)
    ])
    set((s) => ({
      logs: { ...s.logs, [id]: logs.slice(-MAX_LOGS) },
      stats: stats ? { ...s.stats, [id]: { history: stats.history, memMaxMB: stats.memMaxMB } } : s.stats,
      backupStatus: status ? { ...s.backupStatus, [id]: status } : s.backupStatus
    }))
    void get().refreshPlayers(id)
  },

  async refreshPlayers(id) {
    try {
      const players = await api.players.list(id)
      set((s) => ({ players: { ...s.players, [id]: players } }))
    } catch {
      /* server folder missing */
    }
  }
}))

let subscribed = false
function subscribe(): void {
  if (subscribed) return
  subscribed = true
  const set = useApp.setState
  api.on('servers:changed', (servers) => {
    set({ servers })
    // keep a valid selection when servers are added/removed outside the current view
    const { selectedId, select } = useApp.getState()
    if (!servers.some((s) => s.config.id === selectedId)) {
      if (servers[0]) select(servers[0].config.id)
      else set({ selectedId: null })
    }
  })
  api.on('server:state', (st: ServerRuntimeState) => {
    set((s) => ({
      servers: s.servers.map((x) => (x.config.id === st.id ? { ...x, state: st } : x))
    }))
  })
  api.on('server:log', ({ serverId, lines }) => {
    set((s) => {
      const prev = s.logs[serverId] ?? []
      const next = appendLogs(prev, lines)
      return { logs: { ...s.logs, [serverId]: next.length > MAX_LOGS ? next.slice(-MAX_LOGS) : next } }
    })
  })
  api.on('server:stats', ({ serverId, sample, memMaxMB }) => {
    set((s) => {
      const prev = s.stats[serverId]?.history ?? []
      const history = prev.length >= 150 ? [...prev.slice(1), sample] : [...prev, sample]
      return { stats: { ...s.stats, [serverId]: { history, memMaxMB } } }
    })
  })
  api.on('players:changed', ({ serverId, players }) => set((s) => ({ players: { ...s.players, [serverId]: players } })))
  api.on('mods:changed', () => set((s) => ({ modsVersion: s.modsVersion + 1 })))
  api.on('backup:status', (st) => set((s) => ({ backupStatus: { ...s.backupStatus, [st.serverId]: st } })))
  api.on('backups:changed', () => set((s) => ({ backupsVersion: s.backupsVersion + 1 })))
  api.on('progress', (p) => set((s) => ({ progress: { ...s.progress, [p.taskId]: p } })))
  api.on('toast', (t) => useApp.getState().toast(t.kind, t.title, t.message))
  api.on('update', (u) => set({ update: u }))
  api.on('cloud', (c) => set({ cloud: c }))
  void api.cloud.status().then((c) => set({ cloud: c }))
  api.on('protection', (p) => set({ protection: p }))
  void api.app.protection().then((p) => set({ protection: p }), () => undefined)
  void api.app.updateStatus().then((u) => set({ update: u }))
}

export function useSelected(): ServerSummary | null {
  return useApp((s) => s.servers.find((x) => x.config.id === s.selectedId) ?? null)
}

/** Runs an async action, shows a toast on error (and opens the EULA dialog when needed). */
export async function run<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined> {
  try {
    const r = await fn()
    if (success) useApp.getState().toast('success', success)
    return r
  } catch (err) {
    const msg = errorMessage(err)
    if (/\[LIMIT\]/.test(msg)) {
      useApp.getState().openDialog({ kind: 'limit' })
      return undefined
    }
    if (/\[MODSEC\]/.test(msg)) {
      const id = useApp.getState().selectedId
      if (id) useApp.getState().openDialog({ kind: 'mod-security', id, fromStart: true })
      return undefined
    }
    if (/\[MODS\]/.test(msg)) {
      const id = useApp.getState().selectedId
      if (id) useApp.getState().openDialog({ kind: 'mods-doctor', id, fromStart: true })
      return undefined
    }
    if (/\[(BANNED|CONSENT)\]/.test(msg)) {
      void api.cloud.status().then((c) => useApp.setState({ cloud: c }))
    }
    const m = /\[EULA_REQUIRED\]/.exec(msg)
    if (m) {
      const id = useApp.getState().selectedId
      if (id) useApp.getState().openDialog({ kind: 'eula', id })
      return undefined
    }
    useApp.getState().toast('error', t("Ошибка"), msg.replace(/^\[[A-Z_]+\]\s*/, ''))
    return undefined
  }
}
