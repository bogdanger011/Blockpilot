// Implements the typed API (shared/api.ts) on top of CraftCore + Electron dialogs/shell
// and registers every method as an ipcMain handler named `<namespace>.<method>`.
import { serverTemplate } from '@shared/templates'
import { DRIVE_DEFAULTS, googleApp } from './core/DriveBackups'
import { inspectWorldZip, listLocalWorlds } from './core/WorldTransfer'
import { bedrockStatus, installBedrock } from './core/Bedrock'
import type { Host, UpdaterLike } from './host'
import { cpus, homedir, release } from 'node:os'
import { dirname, join } from 'node:path'
import { copyFile, rm } from 'node:fs/promises'
import type { ApiImpl } from '@shared/api'
import type { ModFolder, VpsSaved } from '@shared/types'
import { JsonStore } from './core/Store'
import type { CraftCore } from './CraftCore'
import { probeJava } from './core/JavaDetector'
import { detectAllJava, javaRequirement } from './core/JavaInstaller'
import { inspectServerFolder } from './core/ServerDetector'
import { catalogVersions } from './core/ServerCatalog'
import { getJson } from './core/http'
import { isExecutableFile, safeResolve } from './core/FileManager'
import { inspectMrpack, modpackVersions, searchModpacks } from './core/Modpack'
import { buildClientPack } from './core/ClientPack'
import { curseForgeCategories, validateCurseForgeKey } from './core/CurseForge'
import { curseForgeModpackVersions, inspectCfPack, searchCurseForgeModpacks } from './core/CurseForgeModpack'
import { CATEGORIES, catalogSources, featuredCollections, installFromCatalog, installedNames, isInstalled, searchCatalog } from './core/Catalog'
import type { CatalogHit, CatalogQuery } from '@shared/types'
import { lanIpFor, vpnAddresses } from './core/NetworkHelper'
import { readPropertiesFile, writePropertiesFile } from './core/ConfigParser'
import type { Logger } from './core/Logger'
import type { CloudClient } from './core/CloudClient'
import { withValidation } from './validate'
import { PERMISSIONS } from '@shared/access'
import { t } from '@shared/i18n'
import { applyLanguage } from './lang'
import { ROLLBACK_STARS } from '@shared/types'

export interface AppServices {
  logger: Logger
  updater: UpdaterLike
  installUpdate: () => Promise<void>
  cloud: CloudClient
  botUsername: string
  /** Folder with the 24/7 package (blockpilot-server.cjs, renderer/, install-linux.sh…) for the VPS wizard. */
  server247Dir?: string
  /** Desktop app: tray and launch-at-login follow the settings. */
  applyDesktopSettings?: (s: import('@shared/types').AppSettings) => void
}

const webOnly = (): never => {
  throw new Error(t("Пользователи и приглашения есть только в режиме 24/7 (BlockPilot Headless)"))
}

export function buildApi(core: CraftCore, host: Host, services: AppServices): ApiImpl {
  /** BlockPilot+ features check the signed subscription here, in the main process, not only in the UI. */
  const needPlus = () => {
    if (!services.cloud.rollbackAllowed())
      throw new Error(t("Это работает по подписке BlockPilot+: {0} ⭐ в месяц в Telegram-боте BlockPilot. Если вы уже оформили её, нажмите «Обновить» в Настройки → Аккаунт.", ROLLBACK_STARS))
  }
  // keep the server count in the admin panel current
  const syncCloud = () => void services.cloud.sync(core.processes.all().length)
  const dirOf = (id: string) => core.server(id).dir
  /** Marks catalog hits already on the server: Modrinth by file hashes, Hangar/Spigot by plugin name. */
  const markInstalled = async (id: string, hits: CatalogHit[]): Promise<CatalogHit[]> => {
    const ref = core.modRef(id)
    const projects = hits.some((h) => h.source === 'modrinth') ? await core.mods.installedProjects(ref) : new Set<string>()
    const names = hits.some((h) => h.source !== 'modrinth') ? installedNames((await core.mods.list(id, ref)).flatMap((m) => [m.name, m.id ?? ''])) : new Set<string>()
    return hits.map((h) => ({ ...h, installed: h.source === 'modrinth' ? projects.has(h.id) : isInstalled(h, names) }))
  }
  let vpsFile: JsonStore<{ saved?: VpsSaved }> | null = null
  const vpsStore = () => (vpsFile ??= new JsonStore<{ saved?: VpsSaved }>(join(host.userDataDir, 'vps.json'), {}))
  /** One SSH tunnel to the 24/7 panel, reused while it stays up. */
  const driveStatus = () => ({
    available: core.drive.available,
    connected: core.secrets.has('gdrive'),
    email: core.secrets.get('gdrive-email'),
    settings: { ...DRIVE_DEFAULTS, ...core.settings.get().drive },
    canConnect: host.kind === 'desktop'
  })
  /** World zips picked with servers.pickWorldZip: the only ones servers.create may move in. */
  const pickedWorlds = new Set<string>()
  let panelTunnel: import('./core/VpsInstaller').PanelTunnel | null = null
  /** One install at a time: closing the wizard does not stop the one already running. */
  let vpsInstalling = false
  const tunnelToPanel = async (sshPassword?: unknown) => {
    const saved = vpsStore().get().saved
    if (!saved?.panelUrl) throw new Error(t("Сначала установите BlockPilot на сервер"))
    if (panelTunnel && !panelTunnel.closed) return panelTunnel
    const password = typeof sshPassword === 'string' && sshPassword ? sshPassword : undefined
    if (!saved.keyPath && !password) throw new Error(t("Введите пароль SSH, чтобы открыть панель"))
    const { openPanelTunnel, panelPort } = await import('./core/VpsInstaller')
    panelTunnel = await openPanelTunnel({ ...saved, password, keyPath: password ? undefined : saved.keyPath }, saved.fingerprint, panelPort(saved.panelUrl))
    return panelTunnel
  }
  const modPath = (id: string, folder: ModFolder, fileName: string) => {
    if (folder !== 'mods' && folder !== 'plugins') throw new Error(t("Неверная папка"))
    return safeResolve(dirOf(id), `${folder}/${fileName}`)
  }

  // every call's arguments are checked at this boundary first (validate.ts)
  return withValidation({
    app: {
      getInfo: () => ({
        version: host.version,
        platform: process.platform,
        userDataDir: host.userDataDir,
        defaultBackupRoot: join(host.userDataDir, 'backups'),
        totalMemGB: core.totalMemGB(),
        cpuCount: cpus().length,
        defaultServersDir: core.defaultServersDir()
      }),
      getSettings: () => core.settings.get(),
      updateSettings: async (patch) => {
        const next = { ...core.settings.get(), ...patch }
        next.stopTimeoutSec = Math.max(10, Math.min(600, Number(next.stopTimeoutSec) || 90))
        next.afkMinutes = Math.max(0, Math.min(120, Number(next.afkMinutes) || 0))
        if (!['auto', 'ru', 'en'].includes(next.language)) next.language = 'auto'
        next.backupMirror = typeof next.backupMirror === 'string' && next.backupMirror.trim() ? next.backupMirror.trim() : undefined
        await core.settings.set(next)
        services.applyDesktopSettings?.(next)
        core.geo.enabled = next.geoIpEnabled
        applyLanguage(next.language)
        void core.guard.tick() // new thresholds apply at once
        return next
      },
      selectDirectory: (title, defaultPath) => host.selectDirectory(title ?? t("Выберите папку"), defaultPath),
      selectFile: (title, defaultPath, extensions) =>
        host.selectFile(title, defaultPath, extensions?.length ? [{ name: extensions.join(', '), extensions }] : undefined),
      openPath: async (p) => {
        // only folders — opening an arbitrary file could start an executable
        const { stat } = await import('node:fs/promises')
        if (!(await stat(p).catch(() => null))?.isDirectory()) throw new Error(t("Можно открывать только папки"))
        await host.openPath(p)
      },
      showItemInFolder: async (p) => {
        await host.showItemInFolder(p)
      },
      openExternal: async (url) => {
        if (!/^https?:\/\//.test(url)) throw new Error(t("Разрешены только http(s) ссылки"))
        await host.openExternal(url)
      },
      diagnostics: async () => {
        const servers = await core.summaries()
        const lines = [
          `BlockPilot ${host.version} · ${process.platform} ${process.arch} (${release()}) · ${host.runtime}`,
          `RAM ${core.totalMemGB()} GB · CPU ${cpus().length}`,
          '',
          'Servers:',
          ...servers.map(
            (s) =>
              `- ${s.config.type} ${s.config.version} | ${s.state.status} | java: ${s.config.javaPath} | ram ${s.config.memoryMaxGB}G${s.state.lastError ? ` | error: ${s.state.lastError}` : ''}`
          ),
          '',
          'Recent log:',
          services.logger.tail(120)
        ]
        // don't leak the user's name through home-folder paths
        return lines.join('\n').split(homedir()).join('~')
      },
      openLogs: async () => {
        await host.openPath(services.logger.dir)
      },
      checkUpdates: () => services.updater.check(),
      updateStatus: () => services.updater.status,
      installUpdate: () => services.installUpdate(),
      minimize: () => host.minimize(),
      toggleMaximize: () => host.toggleMaximize(),
      close: () => host.close(),
      protection: async () => core.guard.get()
    },
    java: {
      detect: () => detectAllJava(core.runtimesDir()),
      probe: (p) => probeJava(p),
      requirement: (v) => javaRequirement(v),
      ensure: async (major, taskId) => {
        try {
          const j = await core.ensureJava(major, taskId)
          host.send('progress', { taskId, phase: t("Java {0} готова", j.version), progress: 1, done: true })
          return j
        } catch (err) {
          host.send('progress', { taskId, phase: t("Ошибка"), done: true, error: (err as Error).message })
          throw err
        }
      }
    },
    servers: {
      list: () => core.summaries(),
      inspectFolder: (d) => inspectServerFolder(d),
      add: (input) => core.addServer(input).finally(syncCloud),
      update: (id, patch) => core.updateServer(id, patch),
      remove: (id, deleteFiles) => core.removeServer(id, deleteFiles).finally(syncCloud),
      resetBrokenConfigs: (id) => core.resetBrokenConfigs(id),
      dismissDiagnosis: async (id) => {
        const s = core.server(id)
        if (s.state.diagnosis) s.setState({ diagnosis: undefined })
      },
      start: (id, opts) => core.startServer(id, { skipModCheck: !!opts?.skipModCheck }),
      stop: (id) => core.stopServer(id),
      forceStop: (id) => {
        core.watchdog.onManualStop(id)
        core.server(id).forceStop()
      },
      restart: (id) => core.restartServer(id),
      acceptEula: (id) => core.server(id).acceptEula(),
      sendCommand: (id, command) => core.server(id).exec(command, 'stdin'),
      getLogs: (id) => core.server(id).getLogs(),
      clearLogs: (id) => core.server(id).clearLogs(),
      getStats: (id) => ({
        serverId: id,
        memMaxMB: core.server(id).config.memoryMaxGB * 1024,
        history: core.monitor.history(id)
      }),
      openFolder: async (id) => {
        await host.openPath(dirOf(id))
      },
      catalogVersions: (type, unstable) => catalogVersions(type, unstable),
      create: (input, taskId) => {
        // a world to move in must be one the user picked in this session (never an arbitrary path)
        if (input?.worldZip && !pickedWorlds.has(input.worldZip)) throw new Error(t("Выберите архив с миром ещё раз"))
        return core.createServer(input, taskId).finally(syncCloud)
      },
      inspectModpack: (path) => (/\.zip$/i.test(String(path)) ? inspectCfPack(String(path)) : inspectMrpack(String(path))),
      searchModpacks: (query, source) => {
        if (source !== 'curseforge') return searchModpacks(query ?? {})
        const key = core.curseforgeKey()
        if (!key) throw new Error(t("Сборки CurseForge недоступны: нет ключа CurseForge. Добавьте свой ключ в «Моды и плагины» → CurseForge"))
        return searchCurseForgeModpacks(key, query ?? {})
      },
      modpackVersions: (projectId, source) => {
        if (source !== 'curseforge') return modpackVersions(String(projectId))
        const key = core.curseforgeKey()
        if (!key) throw new Error(t("Сборки CurseForge недоступны: нет ключа CurseForge. Добавьте свой ключ в «Моды и плагины» → CurseForge"))
        return curseForgeModpackVersions(key, String(projectId))
      },
      clonePlan: (id, input) => core.clonePlan(id, input),
      clone: (id, input, taskId) => core.cloneServer(id, input, taskId).finally(syncCloud),
      cancelClone: (taskId) => core.cancelClone(taskId),
      playerPack: (id) => core.playerPackInfo(id),
      templateVersions: async (id) => {
        const tpl = serverTemplate(String(id))
        if (!tpl) throw new Error('bad template')
        const all = (await catalogVersions('paper', false)).filter((v) => v.stable)
        if (!tpl.plugins.length) return all
        // a version counts when Modrinth has a Paper/Bukkit file of every plugin for it
        const lists = await Promise.all(tpl.plugins.map((p) => getJson<{ game_versions: string[] }>(`https://api.modrinth.com/v2/project/${encodeURIComponent(p.id)}`).then((r) => new Set(r.game_versions))))
        return all.filter((v) => lists.every((l) => l.has(v.id)))
      },
      pickWorldZip: async () => {
        const p = await host.selectFile(t("Архив с миром (.zip): на Aternos — «Миры» → скачать"), undefined, [{ name: 'ZIP', extensions: ['zip'] }])
        if (!p) return null
        const info = await inspectWorldZip(p)
        pickedWorlds.add(p)
        return { path: p, name: info.name || info.folder, version: info.version, sizeMB: info.sizeMB }
      },
      savePlayerPack: async (id) => {
        const s = core.server(id)
        const file = await core.playerPackFile(id)
        const ext = /\.zip$/i.test(file.path) ? 'zip' : 'mrpack'
        const safe = (s.config.pack?.name ?? s.config.name).replace(/[<>:"/\\|?*]+/g, '').trim() || 'pack'
        const picked = await host.saveFile(t("Сохранить сборку для игроков"), `${safe}.${ext}`, [{ name: ext === 'zip' ? 'CurseForge modpack' : 'Modrinth modpack', extensions: [ext] }])
        if (picked) await copyFile(file.path, picked.endsWith(`.${ext}`) ? picked : `${picked}.${ext}`)
        if (file.temp) await rm(dirname(file.path), { recursive: true, force: true }).catch(() => undefined)
        return picked || null
      },
      installPlayerPack: async (id, taskId) => {
        if (host.kind !== 'desktop') throw new Error(t("Установить сборку в Minecraft можно только в программе на компьютере игрока"))
        const r = await core.installPlayerPack(id, String(taskId))
        return { profileName: r.profileName, manual: r.manual.length, versionId: r.versionId, tlauncher: r.tlauncher, tlauncherMods: r.tlauncherMods }
      },
      exportClientPack: async (id, address) => {
        const s = core.server(id)
        const safe = s.config.name.replace(/[<>:"/\\|?*]+/g, '').trim() || 'server'
        const picked = await host.saveFile(t("Сохранить сборку для друга"), `${safe}.mrpack`, [{ name: 'Modrinth modpack', extensions: ['mrpack'] }])
        if (!picked) return null
        const out = picked.endsWith('.mrpack') ? picked : `${picked}.mrpack`
        return buildClientPack({ dir: s.dir, type: s.config.type, version: s.config.version, jarFile: s.config.jarFile, name: s.config.name, address: typeof address === 'string' ? address : undefined }, out, core.doctor.scanner)
      }
    },
    journal: {
      list: async (filter, limit) => core.audit.list(limit ?? 300, filter ?? {}),
      clear: async (days) => core.audit.clear(Date.now() - days * 86_400_000),
      export: async (format, filter) => core.audit.export(format, filter ?? {})
    },
    drive: {
      status: () => driveStatus(),
      connect: async () => {
        if (host.kind !== 'desktop') throw new Error(t("Подключить Google Drive можно только в программе на компьютере"))
        const app = googleApp()
        if (!app) throw new Error(t("Google Drive недоступен в этой сборке"))
        const { connectGoogleDrive } = await import('./core/GoogleDrive')
        const r = await connectGoogleDrive(app, (url) => host.openExternal(url))
        await core.secrets.set('gdrive', r.refreshToken)
        await core.secrets.set('gdrive-email', r.email)
        return driveStatus()
      },
      disconnect: async () => {
        const token = core.secrets.get('gdrive')
        await core.secrets.set('gdrive', undefined)
        await core.secrets.set('gdrive-email', undefined)
        if (token) await (await import('./core/GoogleDrive')).revokeGoogleDrive(token)
        return driveStatus()
      },
      updateSettings: async (patch) => {
        const cur = { ...DRIVE_DEFAULTS, ...core.settings.get().drive }
        const next = {
          enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
          keep: Math.max(1, Math.min(50, Math.round(Number(patch.keep ?? cur.keep)) || cur.keep)),
          everyHours: Math.max(1, Math.min(168, Math.round(Number(patch.everyHours ?? cur.everyHours)) || cur.everyHours))
        }
        await core.settings.set({ ...core.settings.get(), drive: next })
        return next
      },
      serverStatus: (id) => core.drive.status(id),
      list: async (id) => (await core.drive.list(id)).map((f) => ({ id: f.id, name: f.name, size: f.size, createdAt: f.createdAt })),
      upload: async (id, backupId) => {
        const b = (await core.backups.list(id)).find((x) => x.id === backupId)
        if (!b) throw new Error(t("Бэкап не найден"))
        await core.drive.upload(id, b)
      },
      download: async (id, fileId) => {
        const backupId = await core.drive.download(id, fileId)
        host.send('backups:changed', { serverId: id })
        return backupId
      },
      remove: (id, fileId) => core.drive.remove(fileId)
    },
    vps: {
      status: () => ({
        available: host.kind === 'desktop' && !!services.server247Dir,
        saved: vpsStore().get().saved,
        hasPassword: core.secrets.has('vps-panel')
      }),
      install: async (input) => {
        if (host.kind !== 'desktop' || !services.server247Dir) throw new Error(t("Установка на VPS доступна только в программе на компьютере"))
        if (vpsInstalling) throw new Error(t("Установка уже идёт — дождитесь её окончания"))
        vpsInstalling = true
        try {
        const { installOnVps } = await import('./core/VpsInstaller')
        const target = {
          host: String(input?.host ?? '').trim(),
          port: Number(input?.port) || 22,
          user: String(input?.user ?? '').trim() || 'ubuntu',
          keyPath: input?.keyPath ? String(input.keyPath) : undefined,
          password: input?.password ? String(input.password) : undefined,
          keyPassphrase: input?.keyPassphrase ? String(input.keyPassphrase) : undefined
        }
        const prev = vpsStore().get().saved
        const pinned = prev && prev.host === target.host && prev.port === target.port ? prev.fingerprint : undefined
        let fp: string | undefined
        const opts = {
          packageDir: services.server247Dir,
          pinned,
          // the app has no panel password for this server (a first install that failed halfway): make one
          resetPassword: !core.secrets.has('vps-panel') || prev?.host !== target.host,
          onFingerprint: (f: string) => (fp = f),
          log: (line: string, step?: import('./core/VpsInstaller').VpsStep) => host.send('vps:log', { line, step })
        }
        let r
        try {
          r = await installOnVps(target, opts)
        } catch (e) {
          // Oracle Linux images log in as opc: try it when the default ubuntu was refused
          if (target.user === 'ubuntu' && target.keyPath && /ubuntu, с Oracle Linux — opc|Сервер не принял ключ/.test((e as Error).message)) {
            host.send('vps:log', { line: t("Пользователь ubuntu не подошёл — пробую opc (образ Oracle Linux)…") })
            target.user = 'opc'
            r = await installOnVps(target, opts)
          } else throw e
        }
        if (r.password) await core.secrets.set('vps-panel', r.password)
        panelTunnel?.close()
        panelTunnel = null
        await vpsStore().set({
          saved: {
            host: target.host,
            port: target.port,
            user: target.user,
            keyPath: target.keyPath,
            fingerprint: fp ?? pinned,
            panelUrl: r.panelUrl,
            installedAt: Date.now(),
            version: host.version,
            reachable: r.reachable,
            os: r.os,
            arch: r.arch,
            memMB: r.memMB
          }
        })
        return r
        } finally {
          vpsInstalling = false
        }
      },
      password: () => core.secrets.get('vps-panel') ?? null,
      resetPassword: async (sshPassword) => {
        const saved = vpsStore().get().saved
        if (!saved) throw new Error(t("Сначала установите BlockPilot на сервер"))
        const { resetPanelPassword } = await import('./core/VpsInstaller')
        const pw = await resetPanelPassword({ ...saved, password: sshPassword ? String(sshPassword) : undefined, keyPath: sshPassword ? undefined : saved.keyPath }, saved.fingerprint)
        await core.secrets.set('vps-panel', pw)
        return pw
      },
      openPanel: async (sshPassword) => {
        await host.openExternal((await tunnelToPanel(sshPassword)).url)
      },
      check: async (sshPassword) => {
        const saved = vpsStore().get().saved
        if (!saved?.panelUrl) return false
        const ok = await tunnelToPanel(sshPassword).then(
          (tun) => fetch(tun.url + '/login', { signal: AbortSignal.timeout(8000) }).then((x) => x.ok, () => false),
          () => false
        )
        await vpsStore().set({ saved: { ...saved, reachable: ok } })
        return ok
      },
      forget: async () => {
        panelTunnel?.close()
        panelTunnel = null
        await vpsStore().set({})
        await core.secrets.set('vps-panel', undefined)
      }
    },
    // users and invitations exist only in the 24/7 web mode (the Headless replaces this namespace)
    access: {
      me: () => ({ multiUser: false, id: 'local', username: 'local', displayName: '', role: 'owner', servers: '*', extra: [], revoked: [], permissions: [...PERMISSIONS] }),
      users: () => webOnly(),
      updateUser: () => webOnly(),
      removeUser: () => webOnly(),
      invite: () => webOnly(),
      invites: () => webOnly(),
      revokeInvite: () => webOnly(),
      sessions: () => [],
      endSession: () => webOnly(),
      endUserSessions: () => webOnly(),
      audit: () => [],
      changePassword: () => webOnly(),
      twoFactorStatus: () => ({ enabled: false, recoveryLeft: 0 }),
      twoFactorBegin: () => webOnly(),
      twoFactorEnable: () => webOnly(),
      twoFactorDisable: () => webOnly(),
      twoFactorReset: () => webOnly()
    },
    watchdog: {
      status: (id) => core.watchdogStatus(id),
      check: (id) => core.watchdogCheck(id),
      reset: (id) => core.watchdogReset(id)
    },
    updates: {
      status: (id) => core.updateStatus(id),
      check: (id) => core.checkUpdates(id),
      apply: (id, keys, taskId) => core.applyUpdates(id, keys, taskId),
      rollback: (id, txId, taskId) => core.rollbackUpdate(id, txId, taskId),
      setPinned: (id, key, pinned) => core.setUpdatePinned(id, key, pinned),
      clearRecovery: (id) => core.clearUpdateRecovery(id),
      migrationPlan: (id, to) => core.migrationPlan(id, String(to)),
      migrate: (id, to, disableMissing, taskId) => core.migrateVersion(id, String(to), !!disableMissing, String(taskId))
    },
    world: {
      localWorlds: () => listLocalWorlds(),
      importLocal: async (id, path, force) => {
        // only a save the scan itself found — the renderer cannot point the import at an arbitrary folder
        const known = (await listLocalWorlds()).find((w) => w.path === path)
        if (!known) throw new Error(t("Мир не найден — обновите список"))
        return core.importWorld(id, known.path, !!force)
      },
      importPick: async (id, kind, force) => {
        const p =
          kind === 'zip'
            ? await host.selectFile(t("Архив с миром (.zip)"), undefined, [{ name: 'ZIP', extensions: ['zip'] }])
            : await host.selectDirectory(t("Папка мира (в ней лежит level.dat)"))
        return p ? core.importWorld(id, p, !!force) : null
      },
      exportZip: async (id) => {
        const s = core.server(id)
        const safe = s.config.name.replace(/[<>:"/\\|?*]+/g, '').trim() || 'world'
        const picked = await host.saveFile(t("Сохранить мир"), `${safe}.zip`, [{ name: 'ZIP', extensions: ['zip'] }])
        if (!picked) return null
        const out = /\.zip$/i.test(picked) ? picked : `${picked}.zip`
        const bytes = await core.exportWorldZip(id, out)
        await host.showItemInFolder(out)
        return { path: out, sizeMB: Math.round(bytes / 1024 / 1024) }
      },
      exportToGame: async (id) => ({ path: await core.exportWorldToGame(id) })
    },
    players: {
      analytics: (id, days) => core.playerAnalytics(id, Number(days) || 7),
      itemIcons: (id, ids) => {
        const s = core.server(id)
        return core.itemIcons.icons(s.dir, s.config.version, Array.isArray(ids) ? ids.map(String) : [])
      },
      list: (id) => core.tracker(id).list(),
      inventory: (id, player) => core.tracker(id).inventory(player),
      action: (id, action) => core.playerAction(id, action),
      rollbackPreview: (id, player, backupId) => core.playerRollback(id).preview(player, backupId),
      rollback: async (id, player, backupId, parts) => {
        needPlus()
        return core.playerRollback(id).apply(player, backupId, parts)
      },
      rollbackTimeline: async (id, player) => {
        needPlus()
        return core.playerRollback(id).timeline(player)
      },
      rollbackUndoList: (id) => core.playerRollback(id).undoList(),
      rollbackUndo: (id, undoId) => core.playerRollback(id).undo(undoId)
    },
    cloud: {
      status: () => services.cloud.status(),
      acceptConsent: async () => {
        await services.cloud.acceptConsent()
        return services.cloud.sync(core.processes.all().length)
      },
      decline: () => host.quit(),
      refresh: () => services.cloud.sync(core.processes.all().length),
      linkTelegram: async () => {
        const link = await services.cloud.linkCode()
        if (!/^https:\/\/t\.me\//.test(link.url)) throw new Error(t("Telegram-бот не настроен на сервере"))
        await host.openExternal(link.url)
      },
      openRollback: async () => {
        if (!services.botUsername) throw new Error(t("Telegram-бот не настроен в этой сборке"))
        await host.openExternal(`https://t.me/${encodeURIComponent(services.botUsername)}?start=rollback`)
      },
      openBot: async () => {
        if (!services.botUsername) throw new Error(t("Telegram-бот не настроен в этой сборке"))
        await host.openExternal(`https://t.me/${encodeURIComponent(services.botUsername)}?start=buy`)
      }
    },
    tools: {
      status: (id) => core.toolsStatus(id),
      install: (id, tool) => core.installTool(id, tool),
      sparkProfile: (id) => core.sparkProfile(id),
      chunky: (id, action, radius) => {
        if (!['start', 'pause', 'continue', 'cancel'].includes(action)) throw new Error('bad action')
        return core.chunky(id, action, Number(radius) || undefined)
      },
      acceptBluemap: (id) => core.acceptBluemap(id),
      resetDimension: (id, dim) => {
        if (dim !== 'nether' && dim !== 'end') throw new Error('bad dimension')
        return core.resetDimension(id, dim)
      }
    },
    telegram: {
      status: async () => core.telegram.status(),
      setToken: (token) => core.telegram.setToken(String(token ?? '')),
      clear: () => core.telegram.clear(),
      link: async () => {
        await host.openExternal(core.telegram.linkUrl())
      },
      setEvents: (patch) => {
        const clean: Record<string, boolean> = {}
        for (const k of ['crash', 'startStop', 'players', 'backups'] as const) if (patch && typeof patch[k] === 'boolean') clean[k] = patch[k] as boolean
        return core.telegram.setEvents(clean)
      },
      setBridge: async (on) => {
        if (on) needPlus()
        return core.telegram.setBridge(!!on)
      },
      test: () => core.telegram.test()
    },
    network: {
      tunnelStatus: async () => core.tunnel.get(),
      tunnelStart: (id) => core.startTunnel(id),
      tunnelUnlink: () => core.tunnel.unlink(),
      tunnelStop: async () => core.tunnel.stop(),
      setTunnelAddress: async (id, address) => {
        const a = String(address ?? '').trim().replace(/^https?:\/\//, '').slice(0, 120)
        if (a && !/^[a-z0-9.-]+(:\d{2,5})?$/i.test(a)) throw new Error(t("Неверный адрес"))
        await core.updateServer(id, { tunnelAddress: a || undefined })
      },
      addresses: async () => ({ lan: lanIpFor(), vpn: vpnAddresses() }),
      diagnose: (id) => core.network.diagnose(core.server(id), true),
      openPort: async (id) => {
        await core.network.openPort(core.server(id))
        // it worked: keep it open on every start from now on, instead of asking again next time
        if (!core.server(id).config.openPortOnStart) await core.updateServer(id, { openPortOnStart: true })
        return core.network.diagnose(core.server(id))
      },
      closePort: async (id) => {
        await core.network.closePort(core.server(id))
        return core.network.diagnose(core.server(id))
      },
      checkExternal: (id) => core.network.checkExternal(core.server(id)),
      allowFirewall: async (id) => {
        await core.network.allowFirewall(core.server(id))
        return core.network.diagnose(core.server(id))
      },
      unblockJava: async (id) => {
        await core.network.unblockJava()
        return core.network.diagnose(core.server(id))
      },
      setAutoOpen: async (id, enabled) => {
        await core.updateServer(id, { openPortOnStart: enabled })
        const s = core.server(id)
        if (enabled && s.isRunning()) await core.network.openPort(s)
        return core.network.diagnose(s)
      },
      bedrockStatus: (id) => bedrockStatus(core.modRef(id)),
      installBedrock: async (id) => {
        await installBedrock(core.modRef(id), core.mods)
        return bedrockStatus(core.modRef(id))
      }
    },
    admin: {
      lists: (id) => core.adminLists(id),
      gamerules: (id, names) => core.gamerules(id, names),
      setGamerule: (id, name, value) => core.setGamerule(id, name, value),
      setServerIcon: (id, png) => core.setServerIcon(id, png),
      setHardcore: (id, on) => core.setHardcore(id, on),
      setHardcoreWipe: (id, on) => core.setHardcoreWipe(id, on),
      cancelHardcoreWipe: async (id) => core.cancelHardcoreWipe(id)
    },
    mods: {
      securityScan: (id) => core.modSecurityScan(id),
      trustJar: (id, sha1, trusted) => core.trustJar(id, sha1, trusted),
      list: (id) => core.mods.list(id, core.modRef(id)),
      setEnabled: async (id, folder, fileName, enabled) => {
        await core.mods.setEnabled(core.modRef(id), folder, fileName, enabled)
      },
      remove: (id, folder, fileName) => core.mods.remove(core.modRef(id), folder, fileName),
      install: (id, paths) => core.mods.install(core.modRef(id), paths),
      openFolder: async (id, folder) => {
        const ref = core.modRef(id)
        const f = folder ?? core.mods.defaultFolder(ref)
        const { mkdir } = await import('node:fs/promises')
        await mkdir(join(ref.dir, f), { recursive: true })
        await host.openPath(join(ref.dir, f))
      },
      reveal: async (id, folder, fileName) => host.showItemInFolder(modPath(id, folder, fileName)),
      checkUpdates: async (id) => {
        await core.mods.checkUpdates(id, core.modRef(id))
        return core.mods.list(id, core.modRef(id))
      },
      update: (id, folder, fileName) => core.mods.update(id, core.modRef(id), folder, fileName),
      updateAll: (id, taskId) =>
        core.mods.updateAll(id, core.modRef(id), (done, total, name) =>
          host.send('progress', {
            taskId,
            phase: name ? t("Обновление {0}", name) : t("Готово"),
            progress: total ? done / total : 1,
            done: done === total
          })
        ),
      searchModrinth: (id, q) => core.mods.searchModrinth(core.modRef(id), q),
      catalogInfo: async (id) => {
        const type = core.server(id).config.type
        const key = core.curseforgeKey()
        const cf = key ? await curseForgeCategories(key, type).then((c) => c.map((x) => x.slug), () => [] as string[]) : []
        return { sources: catalogSources(type, !!key), categories: { ...CATEGORIES, curseforge: cf } }
      },
      curseforgeStatus: async () => ({ configured: core.secrets.has('curseforge'), builtin: !!import.meta.env.MAIN_VITE_CURSEFORGE_KEY }),
      setCurseforgeKey: async (key) => {
        const k = String(key ?? '').trim()
        if (k) await validateCurseForgeKey(k)
        await core.secrets.set('curseforge', k || undefined)
        return { configured: !!k }
      },
      searchCatalog: async (id, query) => {
        const ref = core.modRef(id)
        const q: CatalogQuery = {
          source: (['modrinth', 'curseforge', 'hangar', 'spigot'] as const).find((s) => s === query?.source) ?? 'modrinth',
          query: String(query?.query ?? ''),
          category: typeof query?.category === 'string' && /^[a-z_-]{2,40}$/.test(query.category) ? query.category : undefined,
          sort: (['relevance', 'downloads', 'newest', 'updated'] as const).find((s) => s === query?.sort) ?? 'relevance',
          offset: Number(query?.offset) || 0
        }
        const page = await searchCatalog(ref, q, core.curseforgeKey())
        return { ...page, hits: await markInstalled(id, page.hits) }
      },
      featured: async (id) => {
        const cols = await featuredCollections(core.modRef(id))
        const all = await markInstalled(id, cols.flatMap((c) => c.hits))
        const done = new Set(all.filter((h) => h.installed).map((h) => h.id))
        return cols.map((c) => ({ ...c, hits: c.hits.map((h) => ({ ...h, installed: done.has(h.id) })) }))
      },
      installCatalog: async (id, source, projectId) => {
        if (!['modrinth', 'curseforge', 'hangar', 'spigot'].includes(source)) throw new Error('bad source')
        return installFromCatalog(core.mods, core.modRef(id), source, String(projectId), core.curseforgeKey())
      },
      doctor: (id) => core.doctor.report(core.modRef(id)),
      fixIssues: async (id, modIds) => {
        const res = await core.doctor.fix(core.modRef(id), Array.isArray(modIds) ? modIds.map(String) : undefined)
        const s = core.server(id)
        if (s.state.diagnosis) s.setState({ diagnosis: undefined })
        return res
      },
      installModrinth: (id, projectId) => core.mods.installModrinth(core.modRef(id), projectId)
    },
    files: {
      list: (id, rel) => core.files.list(dirOf(id), rel),
      read: (id, rel) => core.files.read(dirOf(id), rel),
      write: (id, rel, content) => core.files.write(dirOf(id), rel, content),
      mkdir: (id, rel) => core.files.mkdir(dirOf(id), rel),
      createFile: (id, rel) => core.files.createFile(dirOf(id), rel),
      remove: (id, rel) => core.files.remove(dirOf(id), rel),
      rename: (id, rel, newName) => core.files.rename(dirOf(id), rel, newName),
      reveal: async (id, rel) => host.showItemInFolder(safeResolve(dirOf(id), rel)),
      openExternal: async (id, rel) => {
        const full = await core.files.resolveReal(dirOf(id), rel)
        if (isExecutableFile(full)) throw new Error(t("Исполняемые файлы не открываются из BlockPilot (защита от запуска вредоносного кода)"))
        await host.openPath(full)
      },
      importFiles: (id, relDir, paths) => core.files.importFiles(dirOf(id), relDir, paths)
    },
    properties: {
      get: (id) => readPropertiesFile(join(dirOf(id), 'server.properties')),
      save: async (id, values) => {
        await writePropertiesFile(join(dirOf(id), 'server.properties'), values)
        await core.server(id).refreshStaticInfo()
        core.emitServers()
      }
    },
    backups: {
      list: (id) => core.backups.list(id),
      status: (id) => core.backups.status(id),
      createManual: (id, comment) => core.backups.createBackup(id, 'manual', comment),
      runAutoNow: (id) => core.backups.createBackup(id, 'auto'),
      restore: (id, backupId, safety) => core.backups.restore(id, backupId, safety),
      remove: (id, backupId) => core.backups.remove(id, backupId),
      reveal: async (id, backupId) => host.showItemInFolder(core.backups.resolve(id, backupId)),
      updateSettings: (id, patch) => core.updateBackupSettings(id, patch),
      areaPreview: (id, backupId, area) => core.areaRollback(id).preview(backupId, area),
      areaRollback: async (id, backupId, area, restart) => {
        needPlus()
        return core.withServerStopped(id, restart, () => core.areaRollback(id).apply(backupId, area))
      },
      areaUndoList: (id) => core.areaRollback(id).undoList(),
      areaUndo: (id, undoId, restart) => core.withServerStopped(id, restart, () => core.areaRollback(id).undo(undoId))
    }
  })
}
