// Copies finished backups to Google Drive, one at a time per server, and keeps only the newest N there.
// A copy taken back from the Drive lands in the server's manual backups, so restoring it is the usual restore.
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BackupInfo, DriveServerStatus, DriveSettings } from '@shared/types'
import { DriveAuthError, DriveClient, joinProp, splitProp, type DriveApp, type DriveFile } from './GoogleDrive'
import { t } from '@shared/i18n'

export interface DriveBackupsDeps {
  app: DriveApp | null
  /** The saved refresh token, if the user connected a Drive. */
  refreshToken(): string | undefined
  /** The server's name; undefined = the server is gone. */
  server(id: string): { name: string } | undefined
  /** App-wide Drive settings. */
  settings(): DriveSettings
  /** Where the server's manual backups live (a Drive copy is saved there). */
  manualDir(id: string): string
  log(id: string, text: string): void
  /** The saved access stopped working: forget it so the UI asks to connect again. */
  onAuthLost(): void
}

/** The Google client of the official builds (repository secrets); none = no Drive in this build. */
export function googleApp(): DriveApp | null {
  const clientId = import.meta.env.MAIN_VITE_GOOGLE_CLIENT_ID
  const clientSecret = import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

export const DRIVE_DEFAULTS: DriveSettings = { enabled: true, keep: 3, everyHours: 6 }

export class DriveBackups extends EventEmitter {
  private queues = new Map<string, Promise<void>>()
  private state = new Map<string, DriveServerStatus>()
  private client?: { token: string; c: DriveClient }
  /** When the server's last copy went up (from the Drive the first time it is needed). */
  private lastAt = new Map<string, number>()

  constructor(private readonly d: DriveBackupsDeps) {
    super()
  }

  get available(): boolean {
    return !!this.d.app
  }

  private drive(): DriveClient {
    const token = this.d.refreshToken()
    if (!this.d.app) throw new Error(t("Google Drive недоступен в этой сборке"))
    if (!token) throw new Error(t("Google Drive не подключён"))
    if (this.client?.token !== token) this.client = { token, c: new DriveClient(this.d.app, token) }
    return this.client.c
  }

  status(id: string): DriveServerStatus {
    return this.state.get(id) ?? { serverId: id, state: 'idle' }
  }

  private set(id: string, patch: Partial<DriveServerStatus>): void {
    const next = { ...this.status(id), ...patch, serverId: id }
    this.state.set(id, next)
    this.emit('status', next)
  }

  /**
   * Called for every new backup. Manual backups always go up; auto ones at most every `everyHours`, so a
   * backup every 15 minutes does not send gigabytes a day.
   */
  onBackupCreated(id: string, b: BackupInfo): void {
    const cfg = this.d.settings()
    if (!cfg.enabled || !this.d.server(id) || !this.d.app || !this.d.refreshToken()) return
    void (async () => {
      if (b.type === 'auto') {
        let last = this.lastAt.get(id)
        if (last === undefined) last = (await this.list(id).catch(() => []))[0]?.createdAt ?? 0
        this.lastAt.set(id, last)
        if (b.createdAt - last < cfg.everyHours * 3600_000 - 60_000) return
      }
      await this.upload(id, b)
    })().catch(() => undefined)
  }

  /** Copies one backup to the Drive (queued behind the server's other copies). */
  upload(id: string, b: BackupInfo): Promise<void> {
    const run = async () => {
      const s = this.d.server(id)
      if (!s) return
      this.set(id, { state: 'uploading', progress: 0, fileName: b.fileName, error: undefined })
      try {
        const drive = this.drive()
        const folder = await drive.serverFolder(id, s.name)
        let last = 0
        await drive.upload(
          b.filePath,
          b.fileName,
          folder,
          {
            bpServer: id,
            type: b.type,
            createdAt: String(b.createdAt),
            scope: b.scope,
            ...splitProp('worlds', b.worlds.join('|')),
            ...(b.serverVersion ? { version: b.serverVersion.slice(0, 60) } : {})
          },
          (sent, total) => {
            const p = total ? sent / total : 1
            if (p - last >= 0.02 || p === 1) {
              last = p
              this.set(id, { progress: p })
            }
          }
        )
        this.lastAt.set(id, b.createdAt)
        const removed = await this.rotate(drive, id, s.name, this.d.settings().keep)
        this.set(id, { state: 'ok', progress: 1, at: Date.now() })
        this.d.log(id, t("Бэкап скопирован в Google Drive: {0}", b.fileName) + (removed ? t(" (удалено старых копий: {0})", removed) : ''))
      } catch (e) {
        if (e instanceof DriveAuthError) this.d.onAuthLost()
        const msg = (e as Error).message
        this.set(id, { state: 'error', error: msg, at: Date.now() })
        this.d.log(id, t("Не удалось скопировать бэкап в Google Drive: {0}", msg))
        throw e
      }
    }
    const next = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(run)
    this.queues.set(id, next)
    return next
  }

  /** Keeps the newest `keep` copies of the server on the Drive. */
  private async rotate(drive: DriveClient, id: string, name: string, keep: number): Promise<number> {
    const files = await drive.list(id, name)
    const extra = files.slice(Math.max(1, keep))
    for (const f of extra) await drive.remove(f.id)
    return extra.length
  }

  list(id: string): Promise<DriveFile[]> {
    const s = this.d.server(id)
    if (!s) throw new Error(t("Сервер не найден"))
    return this.drive().list(id, s.name)
  }

  remove(fileId: string): Promise<void> {
    return this.drive().remove(fileId)
  }

  /**
   * Takes a copy back from the Drive into the server's manual backups and returns its backup id
   * ("manual/<file>"), ready for the usual restore.
   */
  async download(id: string, fileId: string, onProgress?: (p: number) => void): Promise<string> {
    const f = (await this.list(id)).find((x) => x.id === fileId)
    if (!f) throw new Error(t("Копия не найдена на Google Drive"))
    const dir = this.d.manualDir(id)
    await mkdir(dir, { recursive: true })
    const base = f.name.replace(/\.zip$/i, '').replace(/[^\w.-]/g, '_')
    let name = `drive-${base}.zip`
    for (let i = 2; existsSync(join(dir, name)); i++) name = `drive-${base}-${i}.zip`
    const dest = join(dir, name)
    await this.drive().download(fileId, dest, f.size, (got, total) => onProgress?.(total ? got / total : 0))
    const side = {
      type: 'manual',
      createdAt: f.createdAt,
      comment: t("Из Google Drive"),
      scope: f.props.scope === 'full' ? 'full' : 'worlds',
      worlds: joinProp('worlds', f.props).split('|').filter(Boolean),
      serverVersion: f.props.version
    }
    await writeFile(dest.replace(/\.zip$/, '.json'), JSON.stringify(side, null, 2), 'utf8')
    return `manual/${name}`
  }
}
