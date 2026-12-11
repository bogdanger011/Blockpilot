// Auto-update from GitHub Releases (electron-updater). Only active in packaged builds.
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '@shared/types'
import type { Logger } from './core/Logger'
import { t } from '@shared/i18n'


export class Updater {
  status: UpdateStatus = { state: app.isPackaged ? 'idle' : 'dev', currentVersion: app.getVersion() }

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
    autoUpdater.on('error', (e) => {
      this.log.warn(`Update check failed: ${e?.message ?? e}`)
      this.set({ state: 'error', error: t("Не удалось проверить обновления") })
    })
    setTimeout(() => void this.check(), 15_000)
    setInterval(() => void this.check(), 6 * 3600_000)
  }

  private set(patch: Partial<UpdateStatus>): void {
    this.status = { ...this.status, ...patch }
    this.send(this.status)
  }

  async check(): Promise<UpdateStatus> {
    if (!app.isPackaged) return this.status
    if (this.status.state === 'downloading' || this.status.state === 'ready') return this.status
    try {
      await autoUpdater.checkForUpdates()
    } catch (err) {
      this.log.warn(`Update check failed: ${(err as Error).message}`)
      this.set({ state: 'error', error: t("Не удалось проверить обновления") })
    }
    return this.status
  }

  install(): void {
    autoUpdater.quitAndInstall(false, true)
  }
}
