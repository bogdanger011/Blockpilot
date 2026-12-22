// Auto-update from GitHub Releases (electron-updater). Only active in packaged builds.
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '@shared/types'
import type { Logger } from './core/Logger'
import { t } from '@shared/i18n'

export class Updater {
  status: UpdateStatus = { state: app.isPackaged ? 'idle' : 'dev', currentVersion: app.getVersion() }
  private inFlight: Promise<UpdateStatus> | null = null

  constructor(
    private send: (s: UpdateStatus) => void,
    private log: Logger
  ) {
    if (!app.isPackaged) return
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.logger = null
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }))
    autoUpdater.on('update-not-available', () => this.set({ state: 'latest' }))
    autoUpdater.on('update-available', (i) => this.set({ state: 'downloading', version: i.version, progress: 0 }))
    autoUpdater.on('download-progress', (p) => this.set({ state: 'downloading', progress: p.percent / 100 }))
    autoUpdater.on('update-downloaded', (i) => {
      this.log.info(`Update ${i.version} downloaded`)
      this.set({ state: 'ready', version: i.version })
    })
    // electron-updater both emits 'error' and rejects checkForUpdates(): check() reports only what this missed
    autoUpdater.on('error', (e) => this.fail(e))
    setTimeout(() => void this.check(), 15_000)
    setInterval(() => void this.check(), 6 * 3600_000)
  }

  private set(patch: Partial<UpdateStatus>): void {
    this.status = { ...this.status, ...patch }
    this.send(this.status)
  }

  private fail(e: unknown): void {
    // the HttpError message carries the full response headers: the first line is the useful part
    this.log.warn(`Update check failed: ${String((e as Error)?.message ?? e).split('\n')[0]}`)
    this.set({ state: 'error', error: t("Не удалось проверить обновления") })
  }

  /** Concurrent calls (timer, button clicks) share one request. */
  check(): Promise<UpdateStatus> {
    if (!app.isPackaged || this.status.state === 'downloading' || this.status.state === 'ready') return Promise.resolve(this.status)
    this.inFlight ??= autoUpdater
      .checkForUpdates()
      .catch((e) => this.status.state !== 'error' && this.fail(e))
      .then(() => this.status)
      .finally(() => (this.inFlight = null))
    return this.inFlight
  }

  install(): void {
    // silent: the installer keeps the folder and the per-user/per-machine mode of the installed copy, then starts the app
    autoUpdater.quitAndInstall(true, true)
  }
}
