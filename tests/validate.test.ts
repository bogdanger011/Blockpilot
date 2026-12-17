// Runtime checks of IPC / web API arguments: what a compromised renderer or a hand-made request could send.
import { describe, expect, it } from 'vitest'
import { API_METHODS, type ApiImpl } from '../src/shared/api'
import { InvalidRequestError, SCHEMAS, validateArgs, withValidation } from '../src/main/validate'

const ok = (ns: string, m: string, ...args: unknown[]) => validateArgs(ns, m, args)
const bad = (ns: string, m: string, ...args: unknown[]) => expect(() => validateArgs(ns, m, args)).toThrow(InvalidRequestError)
const ID = '6ec9060a-bf4d-4b95-ad71-90bfb79bbdd0'

describe('IPC argument validation', () => {
  it('has a schema for exactly the methods the API exposes', () => {
    for (const [ns, methods] of Object.entries(API_METHODS)) expect(Object.keys((SCHEMAS as Record<string, object>)[ns]).sort()).toEqual([...(methods as string[])].sort())
  })

  it('accepts the calls the renderer really makes', () => {
    ok('servers', 'start', ID, { skipModCheck: true })
    ok('servers', 'start', ID)
    ok('servers', 'start', ID, null) // undefined after JSON in the web panel
    ok('servers', 'sendCommand', ID, 'say hello')
    ok('properties', 'save', ID, { 'server-ip': '', 'online-mode': 'false', motd: '§aHello' })
    ok('players', 'action', ID, { type: 'tp-coords', player: 'Steve', x: 1, y: 64, z: -3, dimension: 'minecraft:the_nether' })
    ok('players', 'action', ID, { type: 'give', player: 'Alex_Craft', item: 'Diamond', count: 64 })
    ok('mods', 'searchCatalog', ID, { source: 'modrinth', query: '', sort: 'downloads', offset: 0 })
    ok('files', 'write', ID, 'config/a.toml', 'a = 1\n\tb = "x"\r\n')
    ok('vps', 'install', { host: '140.238.1.2', port: 22, user: 'ubuntu', keyPath: 'C:\\keys\\oracle.key' })
    ok('app', 'selectFile', 'Pick', undefined, ['mrpack', 'zip'])
  })

  it('refuses wrong types, ranges and enums', () => {
    bad('servers', 'start', 42)
    bad('servers', 'start', '../../etc')
    bad('servers', 'remove', ID, 'yes')
    bad('java', 'ensure', 1000, 'task')
    bad('servers', 'catalogVersions', 'bukkit')
    bad('tools', 'install', ID, 'rm -rf')
    bad('tools', 'chunky', ID, 'start', -5)
    bad('mods', 'searchCatalog', ID, { source: 'modrinth', query: '', sort: 'random', offset: 0 })
    bad('network', 'setAutoOpen', ID, 1)
    bad('backups', 'updateSettings', ID, { intervalMinutes: Number.NaN })
    bad('backups', 'updateSettings', ID, { maxAutoBackups: 1e9 })
    bad('app', 'openExternal', 'file:///C:/Windows/System32/calc.exe')
    bad('app', 'openExternal', 'javascript:alert(1)')
  })

  it('refuses newlines that would smuggle in extra console commands or properties', () => {
    bad('servers', 'sendCommand', ID, 'say hi\nop Hacker')
    bad('servers', 'sendCommand', ID, 'say hi\rstop')
    bad('servers', 'sendCommand', ID, '')
    bad('properties', 'save', ID, { motd: 'hi\nenable-rcon=true' })
    bad('properties', 'save', ID, { 'bad key=1': 'x' })
    bad('players', 'action', ID, { type: 'message', player: 'Steve', text: 'hi\n/op me' })
    bad('servers', 'update', ID, { jvmArgs: '-Xmx2G\n-Dfoo' })
  })

  it('checks nested objects, discriminated actions and array sizes', () => {
    bad('players', 'action', ID, { type: 'op' })
    bad('players', 'action', ID, { type: 'op', player: 'Steve; stop' })
    bad('players', 'action', ID, { type: 'nuke', player: 'Steve' })
    bad('players', 'action', ID, { type: 'op', player: 'Steve', extra: 1 })
    bad('servers', 'update', ID, { schedule: { restartEnabled: true, restartTime: '25:00:00', warnPlayers: true, backupBeforeRestart: true, commands: [] } })
    bad('servers', 'update', ID, { sleep: { enabled: true, emptyMinutes: 0, wakeOnJoin: true } })
    bad('mods', 'install', ID, Array.from({ length: 501 }, () => 'C:\\a.jar'))
    bad('admin', 'gamerules', ID, 'keepInventory')
    bad('properties', 'save', ID, Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`k${i}`, 'v'])))
  })

  it('refuses unknown fields where nothing should be added, drops them where stored data is echoed back', () => {
    bad('servers', 'create', { type: 'paper', version: '1.21.1', javaPath: 'auto', acceptEula: true, autoRcon: true, evil: 1 }, 'task-1')
    bad('telegram', 'setEvents', { crash: true, adminIds: [1] })
    bad('vps', 'install', { host: '1.2.3.4', port: 22, user: 'root', password: 'x', command: 'rm -rf /' })
    // the settings dialog sends the whole stored config back: an old field must not reach the config file
    const [, patch] = ok('servers', 'update', ID, { name: 'A', memoryMaxGB: 4, legacyField: 'x', id: 'other', createdAt: 1 }) as [string, Record<string, unknown>]
    expect(patch).toEqual({ name: 'A', memoryMaxGB: 4 })
    const [settings] = ok('app', 'updateSettings', { language: 'en', somethingOld: true }) as [Record<string, unknown>]
    expect(settings).toEqual({ language: 'en' })
  })

  it('refuses extra arguments, missing required ones and unknown methods', () => {
    bad('servers', 'stop', ID, 'extra')
    bad('servers', 'stop')
    bad('servers', 'sendCommand', ID)
    bad('servers', 'constructor')
    bad('__proto__', 'polluted')
    bad('servers', 'hasOwnProperty')
    expect(ok('servers', 'stop', ID, undefined, null)).toEqual([ID]) // trailing "not given" values are fine
  })

  it('withValidation runs the handler only with checked arguments', async () => {
    const seen: unknown[][] = []
    const api = withValidation({ servers: { sendCommand: (...a: unknown[]) => (seen.push(a), 'ran'), update: (...a: unknown[]) => (seen.push(a), 'ran') } } as unknown as ApiImpl)
    const s = api.servers as unknown as Record<string, (...a: unknown[]) => unknown>
    expect(() => s.sendCommand(ID, 'stop\nop x')).toThrow(InvalidRequestError)
    expect(seen).toEqual([])
    expect(s.update(ID, { name: 'B', junk: 1 })).toBe('ran')
    expect(seen).toEqual([[ID, { name: 'B' }]])
  })
})

describe('saving the app settings as the settings dialog sends them', () => {
  it('accepts the stored defaults (an empty backup folder means the default one)', async () => {
    const { DEFAULT_SETTINGS } = await import('../src/main/CraftCore')
    expect(() => ok('app', 'updateSettings', { ...DEFAULT_SETTINGS })).not.toThrow()
    expect(() => ok('app', 'updateSettings', { ...DEFAULT_SETTINGS, backupRoot: '', backupMirror: '' })).not.toThrow()
    expect(() => ok('app', 'updateSettings', { ...DEFAULT_SETTINGS, backupRoot: 'D:\\Backups' })).not.toThrow()
    bad('app', 'updateSettings', { ...DEFAULT_SETTINGS, backupRoot: 'x'.repeat(5000) })
  })
})
