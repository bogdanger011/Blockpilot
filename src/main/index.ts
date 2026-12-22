// Electron entry point: window, IPC, lifecycle (graceful stop of running servers on quit).
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, safeStorage, session, shell, Tray } from 'electron'
import { join } from 'node:path'
import type { AppSettings, CraftEvents } from '@shared/types'
import { CraftCore } from './CraftCore'
import { buildApi } from './ipc'
import { electronHost, registerIpc } from './electronHost'
import { electronFetch } from './electronFetch'
import { withAudit } from './auditApi'
import { configureEnv } from './core/env'
import { Logger } from './core/Logger'
import { Updater } from './updater'
import { CloudClient } from './core/CloudClient'
import { getLanguage, t } from '@shared/i18n'
import { applyLanguage, setSystemLocaleProvider } from './lang'
import { installFatalHandlers } from './fatal'

const logger = new Logger(join(app.getPath('userData'), 'logs'))

let mainWindow: BrowserWindow | null = null
let core: CraftCore | null = null
let quitting = false
let tray: Tray | null = null
/** Started by the OS at login: stay in the tray until the user opens the window. */
const startedHidden = process.argv.includes('--hidden')
let trayHintShown = false

// An uncaught exception stops the servers (worlds saved) and exits with code 1 instead of running on in an
// unknown state; a stray rejected promise is logged and shown. See fatal.ts.
const guard = installFatalHandlers({
  log: logger,
  shutdown: async () => {
    quitting = true
    await core?.shutdown()
  },
  timeoutMs: () => ((core?.settings.get().stopTimeoutSec ?? 90) + 30) * 1000,
  exit: (code) => app.exit(code),
  report: (err) => dialog.showErrorBox('BlockPilot', t("Внутренняя ошибка, BlockPilot закрылся. Серверы остановлены, миры сохранены. Подробности в журнале:\n{0}\n\n{1}", logger.file, err instanceof Error ? err.message : String(err))),
  notify: (err) => send('toast', { kind: 'error', title: t("Внутренняя ошибка"), message: t("{0}. Подробности в журнале программы.", err instanceof Error ? err.message : String(err)) })
})

function send<E extends keyof CraftEvents>(event: E, payload: CraftEvents[E]): void;
function send(event: 'toast', payload: { kind: string; title: string; message?: string }): void;
function send(event: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(event, payload)
}

function iconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png')
}

function showWindow(): void {
  if (!mainWindow) createWindow()
  if (mainWindow?.isMinimized()) mainWindow.restore()
  mainWindow?.show()
  mainWindow?.focus()
}

/** The tray icon: open the window, how many servers run, stop them all, quit. */
function updateTray(): void {
  if (!tray || !core) return
  const running = core.processes.running()
  tray.setToolTip(running.length ? t("BlockPilot — запущено серверов: {0}", running.length) : 'BlockPilot')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t("Открыть BlockPilot"), click: showWindow },
      { type: 'separator' },
      { label: running.length ? t("Запущено серверов: {0}", running.length) : t("Серверы не запущены"), enabled: false },
      // one by one through the normal stop (worlds saved); the app keeps running
      { label: t("Остановить все серверы"), enabled: running.length > 0, click: () => void Promise.allSettled(running.map((r) => core!.stopServer(r.id))).then(updateTray) },
      { type: 'separator' },
      { label: t("Выйти"), click: () => app.quit() }
    ])
  )
}

function ensureTray(): void {
  if (tray) return
  const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 })
  tray = new Tray(img)
  tray.on('click', showWindow)
  tray.on('double-click', showWindow)
  updateTray()
}

/** Tray and launch at login follow the settings (called on start and after every settings change). */
function applyDesktopSettings(s: AppSettings): void {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: !!s.launchAtLogin, args: ['--hidden'] })
  }
  if (s.trayOnClose !== false || s.launchAtLogin) ensureTray()
  else if (tray) {
    tray.destroy()
    tray = null
  }
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 680,
    show: false,
    backgroundColor: '#121418',
    title: 'BlockPilot',
    icon: join(__dirname, '../../build/icon.png'),
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    titleBarOverlay: isMac ? undefined : { color: '#121418', symbolColor: '#9aa1ad', height: 38 },
    trafficLightPosition: isMac ? { x: 14, y: 12 } : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      safeDialogs: true
    }
  })

  mainWindow.once('ready-to-show', () => {
    if (!startedHidden || mainWindow?.isVisible()) mainWindow?.show()
  })
  // the cross hides the window into the tray: servers go on running
  mainWindow.on('close', (e) => {
    if (quitting || !core || core.settings.get().trayOnClose === false || !tray) return
    e.preventDefault()
    mainWindow?.hide()
    if (!trayHintShown && tray && process.platform === 'win32') {
      trayHintShown = true
      tray.displayBalloon({ title: 'BlockPilot', content: t("BlockPilot работает в трее, серверы не остановлены. Выйти — правой кнопкой по значку."), iconType: 'info' })
    }
  })
  // External links open in the default browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-attach-webview', (e) => e.preventDefault())
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow?.webContents.getURL()) e.preventDefault()
  })

  if (process.env['ELECTRON_RENDERER_URL']) void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())

  app.whenReady().then(() => {
    app.setAppUserModelId('app.blockpilot.desktop')
    setSystemLocaleProvider(() => app.getPreferredSystemLanguages()[0] ?? app.getLocale())
    // The UI needs no camera, microphone, notifications, geolocation etc. — deny everything but clipboard writes.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'))
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write')
    configureEnv({
      trash: (p) => shell.trashItem(p),
      fetch: electronFetch(net),
      userAgent: `BlockPilot/${app.getVersion()} (desktop Minecraft server panel)`
    })
    logger.info(`BlockPilot ${app.getVersion()} started on ${process.platform} ${process.arch}`)
    const cloud = new CloudClient({
      url: import.meta.env.MAIN_VITE_CLOUD_URL ?? '',
      serverPublicKey: import.meta.env.MAIN_VITE_CLOUD_PUBLIC_KEY ?? '',
      file: join(app.getPath('userData'), 'identity.json'),
      appVersion: app.getVersion(),
      os: process.platform,
      arch: process.arch,
      locale: app.getLocale(),
      // the device key is encrypted with the OS keychain/DPAPI where available
      protect: {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
        decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64'))
      }
    })
    cloud.on('status', (st) => send('cloud', st))
    core = new CraftCore({
      dataDir: app.getPath('userData'),
      emit: send,
      serversDir: join(app.getPath('documents'), 'BlockPilot Servers'),
      logger,
      license: () => cloud.status(),
      openUrl: (url) => void shell.openExternal(url),
      protect: {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
        decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64'))
      }
    })
    const coreRef = core
    applyLanguage(core.settings.get().language)
    // read synchronously by the preload script before the first render
    ipcMain.on('bp:lang', (e) => {
      e.returnValue = getLanguage()
    })
    cloud.startAuto(() => coreRef.processes.all().length)
    const updater = new Updater((s) => send('update', s), logger)
    registerIpc(
      withAudit(buildApi(core, electronHost(() => mainWindow), {
        logger,
        updater,
        installUpdate: async () => {
          quitting = true
          await core?.shutdown()
          updater.install()
        },
        cloud,
        botUsername: import.meta.env.MAIN_VITE_TELEGRAM_BOT ?? '',
        // the 24/7 package uploaded by the VPS wizard: bundled into the installer, out/server in development
        server247Dir: app.isPackaged ? join(process.resourcesPath, 'server247') : join(app.getAppPath(), 'out', 'server'),
        applyDesktopSettings
      }), core.audit),
      () => guard.stopping || quitting
    )
    createWindow()
    applyDesktopSettings(core.settings.get())
    // the tray shows how many servers run
    for (const ev of ['server:state', 'servers:changed'] as const) core.bus.on(ev, () => updateTray())
    // servers marked «start with BlockPilot»
    void core.autoStartServers().then(updateTray)
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  // Never leave Java processes behind: stop running servers gracefully before quitting.
  app.on('before-quit', (e) => {
    if (quitting || !core) return
    const running = core.processes.running()
    // nothing to stop: let the window close for real (the tray handler keeps it otherwise)
    if (running.length === 0) {
      quitting = true
      return
    }
    e.preventDefault()
    void (async () => {
      if (core.settings.get().confirmOnQuit && mainWindow) {
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'question',
          buttons: [t("Остановить и выйти"), t("Отмена")],
          defaultId: 0,
          cancelId: 1,
          title: 'BlockPilot',
          message: t("Запущено серверов: {0}", running.length),
          detail: t("Серверы будут корректно остановлены (команда stop), миры сохранятся.")
        })
        if (response !== 0) return
      }
      quitting = true
      mainWindow?.webContents.send('toast', { kind: 'info', title: t("Остановка серверов…"), message: t("Приложение закроется после сохранения миров.") })
      await core.shutdown()
      app.quit()
    })()
  })

  app.on('window-all-closed', () => {
    // with a tray the app lives on; without one closing the last window quits
    if (process.platform !== 'darwin' && !tray) app.quit()
  })
}
