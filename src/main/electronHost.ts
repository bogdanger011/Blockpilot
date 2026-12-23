// The desktop host: Electron dialogs, shell and the main window; IPC registration with sender checks.
import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import type { ApiImpl } from '@shared/api'
import type { Host } from './host'
import { plainNetworkError } from './core/http'
import { isTrustedSender } from './security'
import { t } from '@shared/i18n'

export function electronHost(getWindow: () => BrowserWindow | null): Host {
  const win = () => getWindow() ?? undefined
  return {
    kind: 'desktop',
    version: app.getVersion(),
    userDataDir: app.getPath('userData'),
    desktopDir: app.getPath('desktop'),
    runtime: `Electron ${process.versions.electron}`,
    selectDirectory: async (title, defaultPath) => {
      const opts = { title, defaultPath, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
      const w = win()
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    selectFile: async (title, defaultPath, filters) => {
      const opts = { title, defaultPath, properties: ['openFile'] as 'openFile'[], filters }
      const w = win()
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    saveFile: async (title, defaultName, filters) => {
      const { join } = await import('node:path')
      const opts = { title, defaultPath: join(app.getPath('desktop'), defaultName), filters }
      const w = win()
      const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts)
      return r.canceled || !r.filePath ? null : r.filePath
    },
    openPath: async (p) => {
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    },
    showItemInFolder: (p) => shell.showItemInFolder(p),
    openExternal: (url) => shell.openExternal(url),
    send: (event, payload) => {
      const w = getWindow()
      if (w && !w.isDestroyed()) w.webContents.send(event, payload)
    },
    minimize: () => getWindow()?.minimize(),
    toggleMaximize: () => {
      const w = getWindow()
      if (!w) return
      if (w.isMaximized()) w.unmaximize()
      else w.maximize()
    },
    close: () => getWindow()?.close(),
    quit: () => app.quit()
  }
}

/** `closing`: the app is shutting down — new requests are refused instead of starting work that gets cut off. */
export function registerIpc(api: ApiImpl, closing: () => boolean = () => false): void {
  for (const [ns, methods] of Object.entries(api)) {
    for (const [name, fn] of Object.entries(methods as Record<string, (...a: unknown[]) => unknown>)) {
      ipcMain.handle(`${ns}.${name}`, async (e, ...args: unknown[]) => {
        if (!isTrustedSender(e.senderFrame?.url)) throw new Error(t("Запрос отклонён: недоверенный источник"))
        if (closing()) throw new Error(t("BlockPilot закрывается"))
        try {
          return await fn(...args)
        } catch (err) {
          // Keep the message clean for the renderer (Electron prefixes it otherwise).
          throw new Error(plainNetworkError((err as Error).message ?? String(err)))
        }
      })
    }
  }
}
