// In-memory mock of the whole backend — used when the UI is opened in a plain browser (`npm run demo`).
// All data here is sample data; nothing touches the disk.
import { PERMISSIONS } from '@shared/access'
import { dateLocale, getLanguage, resolveLanguage, t } from '@shared/i18n'

import type { CraftApi } from '@shared/api'
import type {
  AreaUndo,
  RollbackUndo,
  BedrockStatus,
  WatchdogEvent,
  WatchdogStatus,
  UpdateCheck,
  UpdateHistoryEntry,
  UpdateItem,
  VpsSaved,
  LocalWorld,
  AppSettings,
  BackupInfo,
  BackupSettings,
  BackupStatus,
  CraftEvents,
  FileEntry,
  LogLevel,
  CloudStatus,
  LogLine,
  ModInfo,
  NetworkReport,
  PlayerInfo,
  ServerConfig,
  ServerRuntimeState,
  ServerSummary,
  StatsSample
} from '@shared/types'
import { DEFAULT_BACKUP_SETTINGS, recommendedJavaFor } from '@shared/minecraft'

/** Demo sample data in the current UI language. */
const L = (ru: string, en: string): string => (getLanguage() === 'en' ? en : ru)
/** Demo scenarios from the URL: #consent, #banned, #cgnat, #modcrash, #javablock, #portfail, #noupnp, #doublenat (combinable with the language: #banned&en). */
const demoFlag = (name: string): boolean => location.hash.slice(1).split(/[&,]/).includes(name)

type Listener = (payload: unknown) => void
const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms))
const rnd = (a: number, b: number) => a + Math.random() * (b - a)
const now = () => Date.now()

function cfg(id: string, name: string, type: ServerConfig['type'], version: string, icon: ServerConfig['icon'], ram: number): ServerConfig {
  return {
    hardcoreRun: demoFlag('hcwipe') ? { wipe: true, run: 3, startedAt: now() - 3 * 86400_000, deaths: [{ name: 'StevePro', at: now(), message: 'StevePro was blown up by Creeper' }] } : undefined,
    id,
    name,
    directory: `C:\\Servers\\${name.replace(/\s*[—–]\s*/g, '-').replace(/\s+/g, '-')}`,
    jarFile: type === 'fabric' ? 'fabric-server-launch.jar' : type === 'paper' ? `paper-${version}-133.jar` : 'server.jar',
    javaPath: 'C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.5.11-hotspot\\bin\\java.exe',
    memoryMinGB: 0,
    memoryMaxGB: ram,
    jvmArgs: '',
    serverArgs: 'nogui',
    type,
    version,
    autoRcon: true,
    rconPort: 25575,
    autoRestart: false,
    backup: { ...DEFAULT_BACKUP_SETTINGS },
    createdAt: now() - 86400000 * 30,
    icon
  }
}

function state(id: string, status: ServerRuntimeState['status'], players: number, max: number, port: number, uptimeMs = 0): ServerRuntimeState {
  return {
    id,
    status,
    playersOnline: players,
    maxPlayers: max,
    port,
    address: `192.168.1.42:${port}`,
    rconConnected: status === 'online',
    startedAt: status === 'online' || status === 'starting' ? now() - uptimeMs : undefined,
    onlineAt: status === 'online' ? now() - uptimeMs + 20000 : undefined,
    // #cantjoin = a friend on TLauncher was just turned away
    failedLogin: status === 'online' && demoFlag('cantjoin') ? { name: 'Alex_2', reason: 'auth', at: now() } : undefined,
    hardcoreWipeAt: status === 'online' && demoFlag('hcwipe') ? now() + 45_000 : undefined
  }
}

const servers: ServerSummary[] = [
  demoFlag('modcrash')
    ? { config: cfg('smp', 'Survival SMP', 'fabric', '1.21.1', 'grass', 12), state: state('smp', 'offline', 0, 20, 25565) }
    : { config: cfg('smp', 'Survival SMP', 'fabric', '1.21.1', 'grass', 12), state: state('smp', 'online', 12, 20, 25565, (2 * 86400 + 14 * 3600 + 32 * 60) * 1000) },
  { config: { ...cfg('create', 'Create Modded', 'neoforge', '1.21.1', 'stone', 10), sleep: { enabled: true, emptyMinutes: 10, wakeOnJoin: true } }, state: { ...state('create', 'offline', 0, 20, 25566), sleeping: true } },
  { config: cfg('sky', 'Skyblock Season 4', 'paper', '1.21.4', 'diamond', 6), state: state('sky', 'online', 4, 15, 25567, 5 * 3600 * 1000) },
  { config: cfg('hc', 'Hardcore Vanilla', 'vanilla', '1.21.11', 'nether', 4), state: state('hc', 'offline', 0, 10, 25568) },
  { config: cfg('test', 'Testing Server', 'paper', '26.4', 'end', 2), state: state('test', 'starting', 0, 20, 25569, 4000) }
]

const NAMES = ['StevePro', 'Alex_Craft', 'NetherKing', 'DiamondMiner', 'Jerry_Ruiter', 'DongyTeemo', 'Comtreuckor', 'CraqbCainer', 'JuhoCreator', 'PixelPanda', 'RedstoneRita', 'BlockBuster']
const GEO = [
  { country: L('Россия', 'Russia'), countryCode: 'RU', city: L('Москва', 'Moscow') },
  { country: L('Украина', 'Ukraine'), countryCode: 'UA', city: L('Киев', 'Kyiv') },
  { country: L('Казахстан', 'Kazakhstan'), countryCode: 'KZ', city: L('Алматы', 'Almaty') },
  { country: L('Германия', 'Germany'), countryCode: 'DE', city: L('Берлин', 'Berlin') },
  { country: L('Беларусь', 'Belarus'), countryCode: 'BY', city: L('Минск', 'Minsk') },
  { country: L('Польша', 'Poland'), countryCode: 'PL', city: L('Варшава', 'Warsaw') }
]
const PINGS = [43, 110, 133, 218, 238, 87, 85, 81, 99, 64, 152, 57]

function makePlayers(count: number, extraOffline: number): PlayerInfo[] {
  const list: PlayerInfo[] = []
  for (let i = 0; i < count + extraOffline; i++) {
    const name = NAMES[i % NAMES.length] + (i >= NAMES.length ? String(i) : '')
    const online = i < count
    const dims = ['minecraft:overworld', 'minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end']
    list.push({
      name,
      uuid: `${(0x1a2b3c4d + i * 7919).toString(16).padStart(8, '0')}-44e9-4726-a5be-${(0xfca90e38aaf5 + i).toString(16).slice(-12)}`,
      online,
      afk: online && i === 5,
      ip: `${[95, 178, 46, 188, 31, 79][i % 6]}.${(i * 37) % 255}.${(i * 91) % 255}.${(i * 53) % 255}`,
      geo: GEO[i % GEO.length],
      ping: online ? PINGS[i % PINGS.length] : null,
      loginAt: online ? now() - (i + 1) * 23 * 60000 : undefined,
      lastSeen: online ? now() : now() - (i + 2) * 3600000 * 5,
      firstSeen: now() - 86400000 * (20 + i),
      client: i === 6 ? 'Bedrock (Geyser)' : 'Java',
      gamemode: online ? (i === 0 ? 'creative' : 'survival') : undefined,
      health: online ? Math.round(rnd(8, 20)) : undefined,
      food: online ? Math.round(rnd(10, 20)) : undefined,
      xpLevel: online ? Math.round(rnd(0, 45)) : undefined,
      pos: online ? { x: rnd(-2000, 2000), y: rnd(-40, 140), z: rnd(-2000, 2000), dimension: dims[i % dims.length] } : undefined,
      op: i === 0 || i === 1 || i === 2,
      opLevel: i === 0 ? 4 : i < 3 ? 2 : undefined,
      whitelisted: i < 10,
      banned: !online && i === count + 1,
      banReason: !online && i === count + 1 ? L('Гриферство спавна', 'Griefing the spawn') : undefined,
      ipBanned: false,
      stats: {
        deaths: Math.round(rnd(0, 60)),
        mobKills: Math.round(rnd(50, 4000)),
        playerKills: Math.round(rnd(0, 30)),
        playTimeTicks: Math.round(rnd(2, 300) * 3600 * 20),
        blocksMined: Math.round(rnd(1000, 90000)),
        distanceCm: Math.round(rnd(1, 900) * 100000),
        jumps: Math.round(rnd(500, 40000)),
        itemsCrafted: Math.round(rnd(100, 9000)),
        damageDealt: Math.round(rnd(1000, 90000)),
        damageTaken: Math.round(rnd(1000, 40000))
      }
    })
  }
  return list
}

const players: Record<string, PlayerInfo[]> = {
  smp: demoFlag('modcrash') ? makePlayers(0, 17) : makePlayers(12, 5),
  sky: makePlayers(4, 3),
  create: makePlayers(0, 6),
  hc: makePlayers(0, 2),
  test: []
}

const mod = (name: string, version: string, enabled: boolean, loader: ModInfo['loader'], desc: string, size: number): ModInfo => ({
  fileName: `${name.toLowerCase().replace(/\s+/g, '-')}-${version}.jar${enabled ? '' : '.disabled'}`,
  folder: loader === 'paper' || loader === 'bukkit' ? 'plugins' : 'mods',
  enabled,
  size,
  modifiedAt: now() - 86400000 * 3,
  name,
  version,
  description: desc,
  loader
})

const mods: Record<string, ModInfo[]> = {
  smp: [
    mod('Sodium', '0.6.0', true, 'fabric', L('Оптимизация рендеринга', 'Rendering optimization'), 1_200_000),
    mod('Lithium', '0.13.1', false, 'fabric', L('Оптимизация игровой логики сервера', 'Server game logic optimization'), 780_000),
    mod('Clumps', '19.0.0.1', true, 'fabric', L('Объединяет сферы опыта', 'Merges XP orbs'), 52_000),
    mod('Spark', '1.10.109', true, 'fabric', L('Профилировщик производительности', 'Performance profiler'), 2_900_000),
    mod('Simple Voice Chat', '2.5.24', false, 'fabric', L('Голосовой чат по близости', 'Proximity voice chat'), 6_100_000),
    mod('Fabric API', '0.107.0', true, 'fabric', L('Базовая библиотека Fabric', 'Core Fabric library'), 2_300_000),
    mod('Chunky', '1.4.16', true, 'fabric', L('Прегенерация чанков', 'Chunk pre-generation'), 410_000)
  ],
  sky: [
    mod('LuckPerms', '5.4.145', true, 'bukkit', L('Права и группы', 'Permissions and groups'), 2_400_000),
    mod('EssentialsX', '2.20.1', true, 'paper', L('Базовые команды', 'Essential commands'), 3_200_000),
    mod('WorldEdit', '7.3.8', true, 'bukkit', L('Редактор мира', 'World editor'), 6_800_000)
  ],
  create: [mod('Create', '6.0.4', true, 'neoforge', L('Механизмы и автоматизация', 'Contraptions and automation'), 16_000_000)],
  hc: [],
  test: []
}
mods.smp[1].update = { projectId: 'gvQqBUqZ', versionId: 'x', versionNumber: '0.14.3', fileName: 'lithium-0.14.3.jar', url: '' }

const LOG_SAMPLES: [string, LogLevel][] = [
  ['[Server thread/INFO]: StevePro joined the game', 'info'],
  [L('[Server thread/INFO]: <Alex_Craft> кто идёт в незер?', '[Server thread/INFO]: <Alex_Craft> who is going to the nether?'), 'chat'],
  [L('[Server thread/INFO]: <NetherKing> я, жди у портала', '[Server thread/INFO]: <NetherKing> me, wait at the portal'), 'chat'],
  ['[Server thread/WARN]: Can\'t keep up! Is the server overloaded? Running 2154ms or 43 ticks behind', 'warn'],
  ['[Server thread/INFO]: DiamondMiner has made the advancement [Diamonds!]', 'info'],
  ['[Server thread/INFO]: Jerry_Ruiter was slain by Zombie', 'info'],
  ['[Server thread/INFO]: Saving the game (this may take a moment!)', 'info'],
  ['[Server thread/INFO]: Saved the game', 'info']
]

function ts(t: number) {
  return new Date(t).toLocaleTimeString(dateLocale(), { hour12: false })
}

let lineId = 0
function line(text: string, level: LogLevel, t = now()): LogLine {
  return { id: ++lineId, time: t, text: level === 'system' || level === 'command' ? text : `[${ts(t)}] ${text}`, level }
}

function bootLog(s: ServerSummary): LogLine[] {
  const t0 = now() - 60000
  const v = s.config.version
  return [
    line(`[BlockPilot] ${L('Запуск', 'Launching')}: java -Xmx${s.config.memoryMaxGB}G -jar ${s.config.jarFile} nogui`, 'system', t0),
    line(`[main/INFO]: Loading Minecraft ${v} with Fabric Loader 0.16.9`, 'info', t0 + 400),
    line(`[Server thread/INFO]: Starting minecraft server version ${v}`, 'info', t0 + 1200),
    line('[Server thread/INFO]: Loading properties', 'info', t0 + 1300),
    line(`[Server thread/INFO]: Starting Minecraft server on *:${s.state.port}`, 'info', t0 + 1500),
    line('[Server thread/INFO]: Preparing level "world"', 'info', t0 + 2100),
    line('[Server thread/WARN]: Ambiguity between arguments [teleport, location] and [teleport, destination]', 'warn', t0 + 2200),
    line('[Server thread/INFO]: Starting remote control listener', 'info', t0 + 5000),
    line('[Server thread/INFO]: RCON running on 0.0.0.0:25575', 'info', t0 + 5100),
    line('[Server thread/INFO]: Done (8.412s)! For help, type "help"', 'info', t0 + 8500),
    line(L('[BlockPilot] RCON подключён (127.0.0.1:25575)', '[BlockPilot] RCON connected (127.0.0.1:25575)'), 'system', t0 + 9000),
    line('[User Authenticator #1/INFO]: UUID of player StevePro is 1a2b3c4d-44e9-4726-a5be-fca90e38aaf5', 'info', t0 + 20000),
    line('[Server thread/INFO]: StevePro[/95.0.0.0:51234] logged in with entity id 214 at (12.5, 71.0, -40.3)', 'info', t0 + 20100),
    line('[Server thread/INFO]: StevePro joined the game', 'info', t0 + 20200),
    line('[Server thread/INFO]: StevePro joined the game', 'info', t0 + 30000),
    line(L('[Server thread/INFO]: <StevePro> всем привет!', '[Server thread/INFO]: <StevePro> hi everyone!'), 'chat', t0 + 32000),
    line('[Server thread/ERROR]: Failed to save player data for CraqbCainer', 'error', t0 + 40000),
    line('[Server thread/INFO]: StevePro joined the game', 'info', t0 + 52000)
  ]
}

const logs: Record<string, LogLine[]> = {}
for (const s of servers) logs[s.config.id] = s.state.status === 'offline' ? [] : bootLog(s)

function genHistory(base: { cpu: number; mem: number; tps: number }): StatsSample[] {
  const out: StatsSample[] = []
  for (let i = 60; i > 0; i--) {
    out.push({
      t: now() - i * 2000,
      cpu: Math.max(2, base.cpu + Math.sin(i / 5) * 8 + rnd(-4, 4)),
      memMB: base.mem + Math.sin(i / 9) * 400 + rnd(-80, 80),
      tps: Math.min(20, base.tps + rnd(-0.6, 0.3)),
      mspt: rnd(8, 22),
      entities: Math.round(rnd(640, 720)),
      chunks: Math.round(rnd(1800, 1950))
    })
  }
  return out
}
const stats: Record<string, StatsSample[]> = { smp: genHistory({ cpu: 34, mem: 5900, tps: 19.9 }), sky: genHistory({ cpu: 12, mem: 2600, tps: 20 }) }

const backups: Record<string, BackupInfo[]> = {}
for (const s of servers) {
  const list: BackupInfo[] = []
  for (let i = 0; i < 5; i++) {
    const t = now() - (i * 15 + 7) * 60000
    list.push({ id: `auto/auto-${i}.zip`, type: 'auto', fileName: `auto-${i}.zip`, filePath: '', createdAt: t, size: 412_000_000 + i * 3_000_000, scope: 'worlds', worlds: ['world', 'world_nether', 'world_the_end'], serverVersion: s.config.version })
  }
  list.push({ id: 'manual/manual-1.zip', type: 'manual', fileName: 'manual-1.zip', filePath: '', createdAt: now() - 86400000 * 2, size: 398_000_000, scope: 'worlds', worlds: ['world'], comment: L('Перед обновлением до 1.21.1', 'Before updating to 1.21.1'), serverVersion: s.config.version })
  list.push({ id: 'manual/manual-2.zip', type: 'manual', fileName: 'manual-2.zip', filePath: '', createdAt: now() - 86400000 * 9, size: 1_240_000_000, scope: 'full', worlds: [], comment: L('Полный снимок перед вайпом незера', 'Full snapshot before the nether wipe'), serverVersion: s.config.version })
  backups[s.config.id] = list
}
const nextAuto: Record<string, number> = Object.fromEntries(servers.map((s) => [s.config.id, now() + 8 * 60000 + 31000]))

const properties: Record<string, string> = {
  motd: 'Survival SMP — BlockPilot',
  'max-players': '20',
  difficulty: 'normal',
  gamemode: 'survival',
  // #hcwipe = a hardcore run where everyone just died
  hardcore: demoFlag('hcwipe') ? 'true' : 'false',
  pvp: 'true',
  'white-list': 'true',
  'online-mode': 'true',
  'view-distance': '12',
  'simulation-distance': '10',
  'server-port': '25565',
  'level-name': 'world',
  'enable-rcon': 'true',
  'rcon.port': '25575',
  'rcon.password': 'demo-password',
  'broadcast-rcon-to-ops': 'false',
  'spawn-protection': '16',
  'allow-flight': 'false',
  'enable-command-block': 'false',
  'sync-chunk-writes': 'true'
}

const FILES: Record<string, FileEntry[]> = {
  '': [
    ...['config', 'libraries', 'logs', 'mods', 'world', 'world_nether', 'world_the_end'].map((n) => ({ name: n, path: n, isDirectory: true, size: 0, modifiedAt: now() - 3600000 })),
    ...[
      ['banned-ips.json', 2],
      ['banned-players.json', 180],
      ['eula.txt', 158],
      ['fabric-server-launch.jar', 162_000],
      ['ops.json', 412],
      ['server-icon.png', 4_200],
      ['server.properties', 1_480],
      ['usercache.json', 2_900],
      ['whitelist.json', 940]
    ].map(([n, s]) => ({ name: n as string, path: n as string, isDirectory: false, size: s as number, modifiedAt: now() - 7200000 }))
  ]
}

function savedMockLanguage(): AppSettings['language'] {
  try {
    const v = localStorage.getItem('bp:lang')
    return v === 'ru' || v === 'en' ? v : 'auto'
  } catch {
    return 'auto'
  }
}
// #welcome shows the first-run welcome and tour in the demo
const mockSettings: AppSettings = { geoIpEnabled: true, backupRoot: '', stopTimeoutSec: 90, confirmOnQuit: true, afkMinutes: 5, language: savedMockLanguage(), onboardingDone: !demoFlag('welcome') }

const mockTools: Record<import('@shared/types').ToolId, boolean> = { spark: true, chunky: false, bluemap: false }
let mockTg: import('@shared/types').TelegramStatus = { configured: false, linked: false, events: { crash: true, startStop: true, players: true, backups: false }, bridge: false, polling: false }
let mockTunnel: import('@shared/types').TunnelStatus = { state: 'off', addresses: [], lines: [] }

const demoHit = (source: 'modrinth' | 'curseforge' | 'hangar' | 'spigot', id: string, title: string, description: string, downloads: number, categories: string[], extra: Partial<import('@shared/types').CatalogHit> = {}): import('@shared/types').CatalogHit => ({
  source, id, slug: id, title, description, author: source === 'spigot' ? '' : 'author', downloads, categories, url: 'https://modrinth.com', installable: true, compatible: true, ...extra
})
let mockCf = false
const DEMO_CATALOG: Record<'modrinth' | 'curseforge' | 'hangar' | 'spigot', import('@shared/types').CatalogHit[]> = {
  modrinth: [
    demoHit('modrinth', 'simple-voice-chat', 'Simple Voice Chat', L('Голосовой чат по близости', 'Proximity voice chat'), 79_600_000, ['social'], { installed: true }),
    demoHit('modrinth', 'chunky', 'Chunky', L('Прогрузка мира заранее', 'Pre-generates chunks'), 31_000_000, ['optimization']),
    demoHit('modrinth', 'universal-graves', 'Universal Graves', L('Могилки с вещами после смерти', 'Graves keep your items'), 5_300_000, ['utility']),
    demoHit('modrinth', 'wizards', 'Wizards (RPG Series)', L('Маги, посохи и заклинания', 'Wizards, staves and spells'), 5_800_000, ['magic', 'adventure']),
    demoHit('modrinth', 'simply-swords', 'Simply Swords', L('Новые мечи и уникальное оружие', 'New swords and unique weapons'), 10_600_000, ['adventure']),
    demoHit('modrinth', 'skills', "Pufferfish's Skills", L('Дерево навыков', 'Skill trees'), 4_900_000, ['game-mechanics']),
    demoHit('modrinth', 'create', 'Create', L('Механизмы и автоматизация', 'Contraptions and automation'), 70_000_000, ['technology']),
    demoHit('modrinth', 'terralith', 'Terralith', L('Сотня новых биомов', '100 new biomes'), 25_000_000, ['worldgen']),
    demoHit('modrinth', 'farmers-delight', "Farmer's Delight", L('Готовка и фермерство', 'Cooking and farming'), 40_000_000, ['food'])
  ],
  curseforge: [
    demoHit('curseforge', '238222', 'Just Enough Items (JEI)', L('Рецепты предметов', 'Item recipes'), 400_000_000, ['library-api']),
    demoHit('curseforge', '306612', 'Mekanism', L('Техника и энергия', 'Tech and energy'), 180_000_000, ['technology'], { installable: false, note: L('Автор разрешил скачивание только с сайта', 'The author allows downloads only on the website') })
  ],
  hangar: [
    demoHit('hangar', 'ViaVersion', 'ViaVersion', L('Заходить с новых версий клиента', 'Join with newer clients'), 900_000, ['admin_tools']),
    demoHit('hangar', 'Geyser', 'Geyser', L('Игроки с телефона и консолей (Bedrock)', 'Bedrock players from phones and consoles'), 700_000, ['gameplay'])
  ],
  spigot: [
    demoHit('spigot', '34315', 'Vault', L('Экономика и права для других плагинов', 'Economy & permissions API'), 3_200_000, [], { compatible: undefined }),
    demoHit('spigot', '28140', 'LuckPerms', L('Права и группы игроков', 'Permissions and groups'), 1_900_000, []),
    demoHit('spigot', '9089', 'EssentialsX Premium Kit', L('Пример платного плагина', 'Example of a premium plugin'), 12_000, [], { installable: false, note: L('Платный плагин — только на сайте', 'Premium plugin — on the website only') }),
    demoHit('spigot', '1997', 'ProtocolLib', L('Библиотека для плагинов', 'Library for plugins'), 4_100_000, [], { compatible: false })
  ]
}
let demoDoctorFixed = false
function demoDoctor(): import('@shared/types').ModDoctorReport {
  return {
    checkedAt: Date.now(),
    loader: 'fabric',
    mods: 7,
    issues: demoDoctorFixed
      ? []
      : [
          {
            kind: 'missing',
            severity: 'error',
            modId: 'structure_pool_api',
            requiredBy: ['Wizards (RPG Series)', 'Archers (RPG Series)'],
            requirement: '*',
            message: L('Не хватает мода «structure_pool_api» — он нужен для: Wizards (RPG Series), Archers (RPG Series).', 'Missing mod “structure_pool_api” — it is needed by: Wizards (RPG Series), Archers (RPG Series).'),
            fixable: true
          }
        ]
  }
}

const mockVps: { saved?: VpsSaved; password?: string } = {}

const MOCK_WORLDS: LocalWorld[] = [
  { path: 'C:/Users/Steve/AppData/Roaming/.minecraft/saves/Island', folder: 'Island', name: 'Остров с братом', version: '1.21.1', lastPlayed: Date.now() - 2 * 3600_000, launcher: 'Minecraft' },
  { path: 'C:/Users/Steve/AppData/Roaming/ModrinthApp/profiles/Fabulously Optimized/saves/Castle', folder: 'Castle', name: 'Замок', version: '1.20.4', lastPlayed: Date.now() - 3 * 86400_000, launcher: 'Modrinth · Fabulously Optimized' },
  { path: 'C:/Users/Steve/AppData/Roaming/PrismLauncher/instances/1.21.4/.minecraft/saves/New', folder: 'New', name: 'Новый мир', version: '1.21.4', lastPlayed: Date.now() - 9 * 86400_000, launcher: 'Prism · 1.21.4' }
]

const bedrockInstalled = new Set<string>()
function mockBedrock(id: string): BedrockStatus {
  const type = servers.find((s) => s.config.id === id)?.config.type
  const supported = type !== 'vanilla' && type !== 'forge'
  const on = bedrockInstalled.has(id)
  return { supported, reason: supported ? undefined : t("На чистом Vanilla плагины не ставятся. Создайте сервер Paper той же версии — мир можно перенести, и Bedrock включится одной кнопкой."), geyser: on, floodgate: on, port: 19132, configured: on }
}

const mockPlayerInstalled: Record<string, { profileName: string; at: number }> = {}

/** Demo modpack catalog (themes, loaders and versions like the real sites). */
function mockPacks() {
  const P = (projectId: string, title: string, ru: string, en: string, downloads: number, loaders: string[], gameVersions: string[], tags: string[]) => ({ projectId, slug: projectId, title, description: L(ru, en), downloads, loaders, gameVersions, tags })
  return [
    P('fo', 'Fabulously Optimized', 'Простая и быстрая сборка для красивой картинки и высокого FPS', 'Simple and fast pack for great graphics and high FPS', 9_800_000, ['fabric'], ['1.21.4'], ['light', 'vanilla']),
    P('atm10', 'All the Mods 10', 'Техника и магия, 400+ модов', 'Tech and magic, 400+ mods', 9_100_000, ['neoforge'], ['1.21.1'], ['tech', 'magic']),
    P('bmc', 'Better MC [FABRIC]', 'Ванилла+, сотни улучшений', 'Vanilla+, hundreds of improvements', 4_400_000, ['fabric'], ['1.21.1'], ['vanilla', 'adventure']),
    P('cb', 'Cobblemon Official Modpack', 'Покемоны в Minecraft', 'Pokémon in Minecraft', 3_100_000, ['fabric'], ['1.21.1'], ['adventure']),
    P('rl', 'RLCraft', 'Очень сложное выживание', 'Extremely hard survival', 18_000_000, ['forge'], ['1.12.2'], ['hardcore', 'adventure']),
    P('fn', 'Fear Nightfall', 'Ночь, туман и то, что в нём', 'The night, the fog and what is in it', 2_100_000, ['forge'], ['1.19.2'], ['horror']),
    P('dw', 'The Dweller Pack', 'Тебя кто-то преследует в пещерах', 'Something follows you in the caves', 860_000, ['fabric'], ['1.20.1'], ['horror']),
    P('ch', 'Cave Horror Project', 'Шорохи, тени, пустые шахты', 'Rustling, shadows, empty mines', 540_000, ['forge'], ['1.20.1'], ['horror']),
    P('ftf', 'From the Fog', 'Herobrine возвращается', 'Herobrine returns', 1_300_000, ['fabric'], ['1.21.1'], ['horror']),
    P('ins', 'Insomnia SMP', 'Хоррор для игры с друзьями', 'Horror to play with friends', 310_000, ['neoforge'], ['1.21.1'], ['horror']),
    P('br', 'Backrooms Escape', 'Бесконечные жёлтые комнаты', 'Endless yellow rooms', 720_000, ['fabric'], ['1.20.1'], ['horror']),
    P('za', 'Zombie Apocalypse', 'Выживание среди орд', 'Survival among hordes', 1_800_000, ['forge'], ['1.20.1'], ['horror', 'hardcore']),
    P('ah', 'Analog Horror', 'Кассеты, помехи, сигналы', 'Tapes, static, signals', 190_000, ['fabric'], ['1.21.1'], ['horror']),
    P('ntl', 'Night Terrors Lite', 'Хоррор для слабых ПК', 'Horror for weak PCs', 240_000, ['fabric'], ['1.21.1'], ['horror', 'light']),
    P('sb', 'SkyFactory 5', 'Скайблок с техникой', 'Skyblock with tech', 6_200_000, ['forge'], ['1.20.1'], ['skyblock', 'tech']),
    P('sbo', 'Skyblock One Block', 'Один блок — целый мир', 'One block, a whole world', 2_900_000, ['fabric'], ['1.21.1'], ['skyblock']),
    P('cr', 'Create: Above and Beyond', 'Механизмы и фабрики', 'Machines and factories', 5_100_000, ['forge'], ['1.16.5'], ['tech']),
    P('enig', 'Enigmatica 9', 'Квесты, техника, магия', 'Quests, tech, magic', 3_400_000, ['forge'], ['1.19.2'], ['tech', 'magic']),
    P('pm', 'Prominence II', 'RPG-приключение с боссами', 'RPG adventure with bosses', 4_100_000, ['fabric'], ['1.20.1'], ['adventure', 'magic']),
    P('vh', 'Vault Hunters', 'Хардкорные подземелья', 'Hardcore dungeons', 7_700_000, ['forge'], ['1.18.2'], ['hardcore', 'adventure']),
    P('ad', 'Additive', 'Лёгкая ванилла+ сборка', 'Light vanilla+ pack', 1_100_000, ['fabric'], ['1.21.1'], ['vanilla', 'light']),
    P('mm', 'Medieval MC', 'Средневековье и замки', 'Middle ages and castles', 3_900_000, ['forge'], ['1.20.1'], ['adventure']),
    P('ars', 'Ars Magica Pack', 'Заклинания и ритуалы', 'Spells and rituals', 640_000, ['neoforge'], ['1.21.1'], ['magic']),
    P('duo', 'DuoSoul: Боёвка + Чилл', 'Кооперативная RPG-сборка для двоих', 'Co-op RPG pack for two', 1200, ['fabric'], ['1.21.1'], ['adventure']),
    P('tnp', 'TerraFirmaGreg', 'Реалистичное выживание', 'Realistic survival', 980_000, ['forge'], ['1.20.1'], ['hardcore', 'tech']),
    P('opt', 'Simply Optimized', 'Только оптимизация, +FPS', 'Optimization only, more FPS', 2_600_000, ['fabric'], ['1.21.1'], ['light'])
  ]
}

const mockDrive = {
  connected: false,
  settings: { enabled: true, keep: 3, everyHours: 6 },
  files: [
    { id: 'g1', name: 'auto-2026-12-18_14-00-00.zip', size: 184_000_000, createdAt: Date.now() - 42 * 60_000 },
    { id: 'g2', name: 'manual-2026-12-18_08-12-40.zip', size: 179_500_000, createdAt: Date.now() - 7 * 3600_000 },
    { id: 'g3', name: 'auto-2026-12-17_20-00-00.zip', size: 176_200_000, createdAt: Date.now() - 19 * 3600_000 }
  ]
}
const mockDriveStatus = () => ({ available: true, connected: mockDrive.connected, email: mockDrive.connected ? 'player@gmail.com' : undefined, settings: mockDrive.settings, canConnect: true })

export function createMockApi(): CraftApi {
  const listeners = new Map<string, Set<Listener>>()
  /** Demo clone jobs: taskId → cancel requested. */
  const mockClones = new Map<string, boolean>()
  const emit = <E extends keyof CraftEvents>(e: E, p: CraftEvents[E]) => listeners.get(e)?.forEach((l) => l(p))
  const get = (id: string) => servers.find((s) => s.config.id === id)!
  const setState = (id: string, patch: Partial<ServerRuntimeState>) => {
    const s = get(id)
    s.state = { ...s.state, ...patch }
    emit('server:state', s.state)
  }
  const pushLog = (id: string, text: string, level: LogLevel) => {
    const l = line(text, level)
    logs[id] = [...(logs[id] ?? []), l]
    emit('server:log', { serverId: id, lines: [l] })
  }

  // live simulation
  setInterval(() => {
    for (const s of servers) {
      if (s.state.status !== 'online') continue
      const id = s.config.id
      const prev = stats[id]?.at(-1)
      const sample: StatsSample = {
        t: now(),
        cpu: Math.max(2, Math.min(95, (prev?.cpu ?? 30) + rnd(-6, 6))),
        memMB: Math.max(1500, Math.min(s.config.memoryMaxGB * 1024, (prev?.memMB ?? 4000) + rnd(-180, 200))),
        tps: Math.min(20, Math.max(15, (prev?.tps ?? 20) + rnd(-0.4, 0.4))),
        mspt: rnd(8, 24),
        entities: Math.round(rnd(640, 720)),
        chunks: Math.round(rnd(1800, 1950))
      }
      stats[id] = [...(stats[id] ?? []).slice(-149), sample]
      emit('server:stats', { serverId: id, sample, memMaxMB: s.config.memoryMaxGB * 1024 })
      if (Math.random() < 0.35) {
        const [text, level] = LOG_SAMPLES[Math.floor(Math.random() * LOG_SAMPLES.length)]
        pushLog(id, text, level)
      }
    }
  }, 2000)
  setTimeout(() => {
    setState('test', { status: 'online', onlineAt: now(), rconConnected: true })
    pushLog('test', '[Server thread/INFO]: Done (6.120s)! For help, type "help"', 'info')
  }, 6000)

  const mockCloud: CloudStatus = {
    // #nocloud = a build without the BlockPilot cloud (self-built): free tier, no subscription
    enabled: !demoFlag('nocloud'),
    consent: !demoFlag('consent'),
    mode: 'online',
    maxServers: demoFlag('nocloud') ? 2 : 8,
    free: 2,
    banned: demoFlag('banned'),
    banReason: demoFlag('banned') ? L('Попытка взлома лицензии', 'License cracking attempt') : undefined,
    telegram: { id: 101, username: 'steve_builder' },
    installId: '23fc15fc-0000-4000-8000-000000000000',
    lastSync: now(),
    // #rollback = the player rollback subscription is paid
    rollbackUntil: demoFlag('rollback') ? now() + 24 * 86400_000 : undefined
  }
  const rollbackUndos: Record<string, RollbackUndo[]> = {}
  const rolledBack = new Set<string>()
  const areaUndos: Record<string, AreaUndo[]> = {}
  const netState = { mapped: false, firewall: false, auto: false, javaBlocked: demoFlag('javablock'), upnpOn: !demoFlag('noupnp'), scans: 0 }
  const netReport = (id: string): NetworkReport => ({
    serverId: id,
    running: get(id).state.status !== 'offline',
    port: get(id).state.port,
    bindIp: '',
    lanIp: '192.168.1.42',
    vpnAddresses: [{ kind: 'vpn', name: 'Radmin VPN', address: '26.173.96.87' }],
    gatewayIp: '192.168.1.1',
    publicIp: '95.24.10.7',
    upnp: { available: netState.upnpOn, routerName: 'Keenetic Viva', wanIp: demoFlag('cgnat') ? '100.72.14.3' : demoFlag('greyip') ? '10.118.4.20' : demoFlag('doublenat') ? '192.168.100.5' : '95.24.10.7', mapped: netState.mapped },
    nat: demoFlag('cgnat') ? 'cgnat' : demoFlag('doublenat') || demoFlag('greyip') ? 'double-nat' : 'public',
    router: { vendor: 'keenetic', model: 'Keenetic Viva' },
    upstreamIp: demoFlag('doublenat') ? '192.168.100.1' : undefined,
    firewall: netState.firewall ? 'ok' : 'missing',
    javaBlocked: netState.javaBlocked ? ['Java(TM) Platform SE binary'] : [],
    autoOpen: netState.auto
  })

  const backupStatus = (id: string): BackupStatus => {
    const list = backups[id] ?? []
    return {
      serverId: id,
      running: false,
      nextAutoAt: get(id).config.backup.autoEnabled ? nextAuto[id] : null,
      lastAutoAt: list.find((b) => b.type === 'auto')?.createdAt,
      autoCount: list.filter((b) => b.type === 'auto').length,
      manualCount: list.filter((b) => b.type === 'manual').length,
      totalSize: list.reduce((a, b) => a + b.size, 0)
    }
  }

  const api: CraftApi = {
    isDemo: true,
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(cb as Listener)
      return () => listeners.get(event)?.delete(cb as Listener)
    },
    getPathForFile: (f: File) => f.name,
    uploadFiles: async (files: File[]) => files.map((f) => f.name),
    app: {
      getInfo: async () => ({ version: '1.0.0', platform: 'win32', userDataDir: 'C:\\Users\\you\\AppData\\Roaming\\BlockPilot', defaultBackupRoot: 'C:\\Users\\you\\AppData\\Roaming\\BlockPilot\\backups', totalMemGB: 32, cpuCount: 16, defaultServersDir: 'C:\\Users\\you\\Documents\\BlockPilot Servers', demo: true }),
      getSettings: async () => ({ ...mockSettings }),
      updateSettings: async (p) => {
        Object.assign(mockSettings, p)
        try {
          if (mockSettings.language === 'auto') localStorage.removeItem('bp:lang')
          else localStorage.setItem('bp:lang', resolveLanguage(mockSettings.language))
        } catch {
          /* storage unavailable */
        }
        return { ...mockSettings }
      },
      selectDirectory: async () => 'C:\\Servers\\new-server',
      selectFile: async (title) => (/ключ|key/i.test(title) ? 'C:\\Users\\Steve\\Downloads\\ssh-key-2026-12-11.key' : null),
      openPath: async () => undefined,
      showItemInFolder: async () => undefined,
      openExternal: async (url) => void window.open(url, '_blank'),
      diagnostics: async () => 'BlockPilot 1.0.0 · demo\nServers:\n- fabric 1.21.1 | online',
      openLogs: async () => undefined,
      checkUpdates: async () => ({ state: 'latest', currentVersion: '1.0.0' }),
      updateStatus: async () => ({ state: 'idle', currentVersion: '1.0.0' }),
      installUpdate: async () => undefined,
      minimize: async () => undefined,
      toggleMaximize: async () => undefined,
      close: async () => undefined,
      // #lowdisk / #lowram show the resource protection warnings in the demo
      protection: async () => {
        const low = demoFlag('lowdisk'), ram = demoFlag('lowram')
        const alerts: import('@shared/types').ProtectionAlert[] = []
        if (low) alerts.push({ key: 'disk:C', level: 'warning', title: L('Мало места на диске (диск C:)', 'Low disk space (drive C:)'), detail: L('Свободно 7.4 ГБ.', '7.4 GB free.'), since: now() })
        if (ram) alerts.push({ key: 'ram', level: 'critical', title: L('Мало оперативной памяти', 'Low memory'), detail: L('Занято 96% (15.4 из 16 ГБ).', '96% used (15.4 of 16 GB).'), since: now() })
        return {
          enabled: true,
          level: ram ? 'critical' : low ? 'warning' : 'normal',
          host: { t: now(), cpu: 23, memTotalMB: 16384, memAvailableMB: ram ? 650 : 7300, disks: [{ path: 'C:\\', label: L('диск C:', 'drive C:'), freeGB: low ? 7.4 : 182, totalGB: 476 }] },
          alerts
        }
      }
    },
    java: {
      detect: async () => {
        await wait(300)
        return [
          { path: 'C:\\Program Files\\Eclipse Adoptium\\jdk-25.0.1.8-hotspot\\bin\\java.exe', version: '25.0.1', major: 25, vendor: 'Eclipse Temurin' },
          { path: 'C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.5.11-hotspot\\bin\\java.exe', version: '21.0.5', major: 21, vendor: 'Eclipse Temurin' },
          { path: 'C:\\Program Files\\Java\\jdk-17\\bin\\java.exe', version: '17.0.12', major: 17, vendor: 'Oracle' }
        ]
      },
      probe: async () => null,
      requirement: async (v) => recommendedJavaFor(v),
      ensure: async (major, taskId) => {
        for (let i = 1; i <= 8; i++) {
          emit('progress', { taskId, phase: L(`Загрузка Java ${major} (44 МБ)`, `Downloading Java ${major} (44 MB)`), progress: i / 8 })
          await wait(180)
        }
        emit('progress', { taskId, phase: L(`Java ${major} готова`, `Java ${major} is ready`), progress: 1, done: true })
        return { path: `C:\\Users\\you\\AppData\\Roaming\\BlockPilot\\runtimes\\temurin-${major}\\bin\\java.exe`, version: `${major}.0.5`, major, vendor: 'Eclipse Temurin · BlockPilot', managed: true }
      }
    },
    servers: {
      list: async () => servers,
      inspectFolder: async (d) => ({ directory: d, exists: true, suggestedName: 'new-server', type: 'paper', version: '1.21.4', jarCandidates: ['paper-1.21.4-232.jar'], suggestedJar: 'paper-1.21.4-232.jar', hasEula: true, eulaAccepted: false, hasProperties: true, hasWorld: true, recommendedJava: 21 }),
      add: async (input) => {
        const id = `s${Date.now()}`
        const s: ServerSummary = { config: { ...cfg(id, input.name, input.type, input.version, input.icon ?? 'grass', input.memoryMaxGB), directory: input.directory }, state: state(id, 'offline', 0, 20, 25570) }
        servers.push(s)
        players[id] = []
        mods[id] = []
        backups[id] = []
        logs[id] = []
        emit('servers:changed', [...servers])
        return s
      },
      update: async (id, patch) => {
        const s = get(id)
        s.config = { ...s.config, ...patch, backup: { ...s.config.backup, ...(patch.backup ?? {}) } }
        emit('servers:changed', [...servers])
        return s
      },
      remove: async (id) => {
        servers.splice(servers.findIndex((s) => s.config.id === id), 1)
        emit('servers:changed', [...servers])
      },
      start: async (id) => {
        setState(id, { status: 'starting', startedAt: now(), sleeping: false, diagnosis: undefined })
        if (demoFlag('modcrash') && !demoDoctorFixed && get(id).config.type === 'fabric') {
          // #modcrash: Fabric refuses to start because a dependency is missing, then the crash banner explains it
          pushLog(id, `[BlockPilot] ${L('Запуск', 'Launching')}: java -Xmx${get(id).config.memoryMaxGB}G -jar ${get(id).config.jarFile} nogui`, 'system')
          setTimeout(() => pushLog(id, '[main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.9', 'info'), 600)
          setTimeout(() => {
            pushLog(id, '[main/ERROR]: Incompatible mods found!', 'error')
            pushLog(id, "net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!", 'error')
            pushLog(id, "A potential solution has been determined: Install structure_pool_api, any version.", 'error')
            pushLog(id, "Mod 'Wizards (RPG Series)' (wizards) requires any version of structure_pool_api, which is missing!", 'error')
            pushLog(id, "Mod 'Archers (RPG Series)' (archers) requires any version of structure_pool_api, which is missing!", 'error')
          }, 1400)
          setTimeout(() => {
            pushLog(id, L('[BlockPilot] Процесс завершён (код 1)', '[BlockPilot] Process exited (code 1)'), 'system')
            const issues = demoDoctor().issues
            setState(id, {
              status: 'crashed',
              startedAt: undefined,
              lastExitCode: 1,
              diagnosis: {
                at: now(),
                hint: 'mods',
                title: L('Сервер не запустился: проблемы с модами (1)', 'The server did not start: mod problems (1)'),
                explanation: L('Каким-то модам не хватает других модов или нужна другая версия. BlockPilot может скачать недостающее с Modrinth.', 'Some mods need other mods or a different version. BlockPilot can download what is missing from Modrinth.'),
                issues,
                suspects: []
              }
            })
          }, 2300)
          return
        }
        pushLog(id, `[BlockPilot] ${L('Запуск', 'Launching')}: java -Xmx${get(id).config.memoryMaxGB}G -jar ${get(id).config.jarFile} nogui`, 'system')
        setTimeout(() => pushLog(id, `[Server thread/INFO]: Starting minecraft server version ${get(id).config.version}`, 'info'), 700)
        setTimeout(() => pushLog(id, '[Server thread/INFO]: Preparing level "world"', 'info'), 1500)
        setTimeout(() => {
          pushLog(id, '[Server thread/INFO]: Done (3.204s)! For help, type "help"', 'info')
          setState(id, { status: 'online', onlineAt: now(), rconConnected: true })
        }, 3200)
      },
      stop: async (id) => {
        if (get(id).state.sleeping) return setState(id, { sleeping: false })
        setState(id, { status: 'stopping' })
        pushLog(id, '> stop', 'command')
        pushLog(id, '[Server thread/INFO]: Stopping the server', 'info')
        setTimeout(() => {
          pushLog(id, '[Server thread/INFO]: Saving worlds', 'info')
          pushLog(id, L('[BlockPilot] Процесс завершён (код 0)', '[BlockPilot] Process exited (code 0)'), 'system')
          setState(id, { status: 'offline', startedAt: undefined, playersOnline: 0, rconConnected: false })
          players[id] = players[id].map((p) => ({ ...p, online: false, lastSeen: now() }))
          emit('players:changed', { serverId: id, players: players[id] })
        }, 2200)
      },
      forceStop: async (id) => {
        pushLog(id, L('[BlockPilot] FORCE STOP: завершение процесса…', '[BlockPilot] FORCE STOP: terminating the process…'), 'system')
        setState(id, { status: 'offline', startedAt: undefined, playersOnline: 0, rconConnected: false })
      },
      dismissDiagnosis: async () => {},
      resetBrokenConfigs: async () => ['config/archers/villages.json.broken-demo'],
      restart: async (id) => {
        await api.servers.stop(id)
        setTimeout(() => void api.servers.start(id), 2600)
      },
      acceptEula: async () => undefined,
      sendCommand: async (id, command) => {
        pushLog(id, `> ${command}`, 'command')
        if (/^list/.test(command)) pushLog(id, `[Server thread/INFO]: There are ${get(id).state.playersOnline} of a max of ${get(id).state.maxPlayers} players online: ${players[id].filter((p) => p.online).map((p) => p.name).join(', ')}`, 'info')
        else if (/^say /.test(command)) pushLog(id, `[Server thread/INFO]: [Server] ${command.slice(4)}`, 'info')
        else pushLog(id, `[Server thread/INFO]: Executed: ${command}`, 'info')
        return { ok: true, via: 'stdin', command }
      },
      getLogs: async (id) => logs[id] ?? [],
      clearLogs: async (id) => void (logs[id] = []),
      getStats: async (id) => ({ serverId: id, memMaxMB: get(id).config.memoryMaxGB * 1024, history: stats[id] ?? [] }),
      openFolder: async () => undefined,
      catalogVersions: async (type, unstable) => {
        await wait(250)
        const modern = ['26.4', '26.3', '26.2', '26.1.2', '1.21.11', '1.21.10', '1.21.8', '1.21.4', '1.21.1', '1.21', '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2']
        const legacy = ['1.17.1', '1.16.5', '1.15.2', '1.14.4', '1.13.2', '1.12.2', '1.11.2', '1.10.2', '1.9.4', '1.8.9', '1.8.8', '1.7.10', '1.6.4', '1.5.2']
        let ids = [...modern, ...legacy]
        if (type === 'neoforge') ids = modern.slice(0, 11)
        if (type === 'fabric') ids = [...modern, '1.17.1', '1.16.5', '1.15.2', '1.14.4']
        if (type === 'paper' || type === 'purpur') ids = ids.filter((v) => v !== '1.7.10' && v !== '1.6.4' && v !== '1.5.2')
        const list = ids.map((id) => ({ id, stable: true }))
        return unstable && type === 'vanilla' ? [{ id: '26.5-snapshot-2', stable: false }, { id: '26.5-snapshot-1', stable: false }, ...list] : list
      },
      templateVersions: async (tpl) => {
        await wait(250)
        const ids = tpl === 'anarchy' ? ['26.4', '26.3', '1.21.11', '1.21.4', '1.21.1', '1.20.6'] : ['1.21.11', '1.21.4', '1.21.1', '1.20.6']
        return ids.map((id) => ({ id, stable: true }))
      },
      pickWorldZip: async () => {
        await wait(400)
        return { path: 'C:\\Users\\you\\Downloads\\world-aternos.zip', name: L('Наш мир с Aternos', 'Our Aternos world'), version: '1.21.1', sizeMB: 186 }
      },
      playerPack: async (id) => {
        const s = get(id)
        return {
          available: ['fabric', 'forge', 'neoforge', 'quilt'].includes(s.config.type),
          pack:
            s.config.name === 'Create Modded'
              ? undefined
              : { source: 'modrinth' as const, projectId: 'atm10', slug: 'all-the-mods-10', name: 'All the Mods 10', version: '2.41', loader: s.config.type as 'fabric', mcVersion: s.config.version, url: 'https://modrinth.com/modpack/all-the-mods-10' },
          loader: s.config.type,
          mcVersion: s.config.version,
          minecraftFound: true,
          installed: mockPlayerInstalled[id]
        }
      },
      savePlayerPack: async () => {
        await wait(500)
        return 'C:\\Users\\you\\Desktop\\All the Mods 10.mrpack'
      },
      installPlayerPack: async (id, taskId) => {
        const steps = ['Fabric…', ...Array.from({ length: 12 }, (_, i) => L(`Моды сборки: ${(i + 1) * 35} из 418`, `Pack mods: ${(i + 1) * 35} of 418`))]
        for (let i = 0; i < steps.length; i++) {
          emit('progress', { taskId, phase: steps[i], progress: i / steps.length })
          await wait(220)
        }
        emit('progress', { taskId, phase: L('Готово', 'Done'), progress: 1, done: true })
        mockPlayerInstalled[id] = { profileName: 'All the Mods 10 (BlockPilot)', at: Date.now() }
        return { profileName: 'All the Mods 10 (BlockPilot)', manual: 0, versionId: 'BlockPilot-All-the-Mods-10', tlauncher: true, tlauncherMods: true }
      },
      exportClientPack: async () => {
        await wait(900)
        return { path: 'C:\\Users\\you\\Desktop\\Survival SMP.mrpack', fromModrinth: 6, bundled: [], skippedServerOnly: [], loader: 'fabric 0.16.14', minecraft: '1.21.1' }
      },
      inspectModpack: async () => ({ name: 'DuoSoul: Боёвка + Чилл', version: '1.0.1', type: 'fabric', mcVersion: '1.21.1', loaderVersion: '0.20.1', files: 54, serverFiles: 49, clientOnly: 5, sizeBytes: 137_000_000 }),
      modpackVersions: async (projectId) => {
        await wait(250)
        const mc = projectId === 'fo' ? ['1.21.4', '1.21.1', '1.20.1'] : ['1.21.1', '1.20.1']
        return mc.flatMap((v, i) => [
          { id: `${projectId}-${v}-b`, name: `${7 - i}.1.0-beta`, versionNumber: `${7 - i}.1.0-beta`, gameVersions: [v], loaders: ['fabric'], type: 'beta' as const, published: '2026-11-20T00:00:00Z' },
          { id: `${projectId}-${v}`, name: `${7 - i}.0.2`, versionNumber: `${7 - i}.0.2`, gameVersions: [v], loaders: v === '1.20.1' ? ['forge'] : ['fabric'], type: 'release' as const, published: '2026-10-01T00:00:00Z' }
        ])
      },
      searchModpacks: async (q) => {
        await wait(300)
        const words = (q.query ?? '').toLowerCase()
        const found = mockPacks().filter(
          (h) => (!words || h.title.toLowerCase().includes(words)) && (!q.category || h.tags.includes(q.category)) && (!q.loader || h.loaders.includes(q.loader)) && (!q.gameVersion || h.gameVersions.includes(q.gameVersion))
        )
        const sorted = q.sort === 'newest' ? [...found].reverse() : found
        const offset = q.offset ?? 0
        // the demo catalog pretends to be as big as the real one
        const total = q.category === 'horror' ? 1230 : q.category ? 2400 + found.length * 13 : 4812
        return { total: words || q.loader || q.gameVersion ? found.length : total, hits: sorted.slice(offset, offset + 24).map(({ tags: _t, ...h }) => h) }
      },
      clonePlan: async (id, input) => {
        await wait(300)
        const src = get(id)
        const name = input.name.trim() || L(`${src.config.name} — копия`, `${src.config.name} — copy`)
        const folder = input.folderName?.trim() || name.replace(/\s*[—–]\s*/g, '-').replace(/\s+/g, '-')
        const bytes = input.mode === 'full' ? 2_340_000_000 : 410_000_000
        const running = src.state.status === 'online' || src.state.status === 'starting'
        return {
          sourceId: id,
          sourceName: src.config.name,
          name,
          destination: `${input.parentDirectory || 'C:\\Users\\you\\Documents\\BlockPilot Servers'}\\${folder}`,
          mode: input.mode,
          bytes,
          files: input.mode === 'full' ? 4812 : 960,
          freeBytes: 118_000_000_000,
          needBytes: Math.ceil(bytes * 1.05) + 200 * 1024 * 1024,
          worlds: input.mode === 'fresh' ? ['world', 'world_nether', 'world_the_end'] : [],
          skipped: [],
          running,
          hotAvailable: running && !!src.state.rconConnected,
          warnings: running && input.mode === 'full' && !src.state.rconConnected ? [L('Сервер запущен, а RCON не подключён: на время копирования его придётся остановить (с сохранением мира), потом он запустится снова.', 'The server is running without RCON: it has to be stopped for the copy (the world is saved) and is started again afterwards.')] : []
        }
      },
      clone: async (id, input, taskId) => {
        const src = get(id)
        const steps = [L('Проверка', 'Checks'), L('Сохранение мира', 'Saving the world'), L('Копирование файлов', 'Copying files'), L('Настройка копии', 'Setting up the copy')]
        mockClones.set(taskId, false)
        const step = async (i: number, phase: string, p?: number, ms = 400) => {
          if (mockClones.get(taskId)) {
            mockClones.delete(taskId)
            emit('progress', { taskId, phase: L('Ошибка', 'Error'), done: true, error: L('Копирование отменено', 'Copying cancelled'), step: i, steps })
            throw new Error(L('Копирование отменено', 'Copying cancelled'))
          }
          emit('progress', { taskId, phase, progress: p, step: i, steps })
          await wait(ms)
        }
        await step(0, L('Проверка места и папок…', 'Checking space and folders…'))
        await step(1, input.mode === 'full' && src.state.status === 'online' ? L('Сохранение мира (save-off, save-all flush)…', 'Saving the world (save-off, save-all flush)…') : L('Мир не нужно сохранять', 'Nothing to save'))
        for (let i = 0; i <= 10; i++) await step(2, L('Копирование файлов…', 'Copying files…'), i / 10, 300)
        await step(3, L('Настройка копии: порты, RCON, пути…', 'Setting up the copy: ports, RCON, paths…'))
        mockClones.delete(taskId)
        const copyId = `s${Date.now()}`
        const name = input.name.trim() || L(`${src.config.name} — копия`, `${src.config.name} — copy`)
        const copy: ServerSummary = {
          config: { ...src.config, id: copyId, name, directory: `C:\\Users\\you\\Documents\\BlockPilot Servers\\${name.replace(/\s*[—–]\s*/g, '-').replace(/\s+/g, '-')}`, openPortOnStart: false, tunnelAddress: undefined, schedule: undefined, autoRestart: false, createdAt: now(), clonedFrom: { id, name: src.config.name, at: now(), mode: input.mode } },
          state: state(copyId, 'offline', 0, src.state.maxPlayers, 25570 + servers.length)
        }
        servers.push(copy)
        players[copyId] = input.mode === 'full' ? (players[id] ?? []).map((p) => ({ ...p, online: false })) : []
        mods[copyId] = [...(mods[id] ?? [])]
        backups[copyId] = []
        logs[copyId] = []
        emit('servers:changed', [...servers])
        emit('progress', { taskId, phase: L('Готово', 'Done'), progress: 1, done: true, step: steps.length, steps })
        return copy
      },
      cancelClone: async (taskId) => {
        if (mockClones.has(taskId)) mockClones.set(taskId, true)
      },
      create: async (input, taskId) => {
        const steps = ['Java', L('Ядро сервера', 'Server core'), L('Настройка', 'Configuration'), L('Запуск', 'Start')]
        const phases: [number, string][] = [
          [0, L(`Java ${recommendedJavaFor(input.version)}: уже установлена`, `Java ${recommendedJavaFor(input.version)}: already installed`)],
          [1, `${L('Загрузка', 'Downloading')} ${input.type}-${input.version}.jar`],
          [1, `${L('Загрузка', 'Downloading')} ${input.type}-${input.version}.jar`],
          [1, L('Установка: скачивание библиотек…', 'Installing: downloading libraries…')],
          [2, L('Настройка server.properties…', 'Configuring server.properties…')],
          [3, L('Запуск сервера…', 'Starting the server…')]
        ]
        for (let i = 0; i < phases.length; i++) {
          emit('progress', { taskId, phase: phases[i][1], progress: (i % 3) / 3 + 0.3, step: phases[i][0], steps })
          await wait(450)
        }
        const name = input.name || `${input.type[0].toUpperCase()}${input.type.slice(1)} ${input.version}`
        const s = await api.servers.add({ name, directory: `C:\\Users\\you\\Documents\\BlockPilot Servers\\${name.replace(/\s*[—–]\s*/g, '-').replace(/\s+/g, '-')}`, jarFile: 'server.jar', javaPath: 'auto', memoryMaxGB: input.memoryMaxGB || 4, type: input.type, version: input.version, autoRcon: input.autoRcon, icon: input.icon })
        emit('progress', { taskId, phase: L('Готово', 'Done'), progress: 1, done: true, step: steps.length, steps })
        if (input.startAfter) void api.servers.start(s.config.id)
        return s
      }
    },
    players: {
      analytics: async (_id, days) => {
        await wait(300)
        const curve = [0.4, 0.2, 0.1, 0.1, 0, 0, 0, 0.1, 0.3, 0.5, 0.8, 1.1, 1.6, 2.1, 2.8, 3.6, 4.9, 6.2, 7.4, 8.1, 7.2, 5.4, 3.1, 1.4]
        const byDay = Array.from({ length: days }, (_, i) => {
          const d = new Date(Date.now() - (days - 1 - i) * 86_400_000)
          const weekend = d.getDay() === 0 || d.getDay() === 6
          const players = Math.round((weekend ? 17 : 11) + Math.sin(i) * 3)
          return { day: d.toISOString().slice(0, 10), players, hours: Math.round(players * (weekend ? 3.4 : 2.2) * 10) / 10 }
        })
        const names = ['StevePro', 'Alex_Craft', 'NetherKing', 'DiamondMiner', 'Jerry_Ruiter', 'DongyTeemo', 'CraqbCainer', 'Lil_Bebra', 'Kostya228', 'MineGirl']
        return {
          days,
          byHour: curve.map((avg, hour) => ({ hour, avg })),
          byDay,
          peak: { players: 14, at: Date.now() - 2 * 86_400_000 + 3 * 3_600_000 },
          uniquePlayers: days > 7 ? 41 : 23,
          newPlayers: days > 7 ? 19 : 8,
          returned: days > 7 ? 12 : 5,
          top: names.map((name, i) => ({ name, hours: Math.round((days > 7 ? 64 : 18) * Math.pow(0.78, i) * 10) / 10, visits: Math.round((days > 7 ? 28 : 9) * Math.pow(0.85, i)) })),
          since: Date.now() - 34 * 86_400_000
        }
      },
      // the demo has no Minecraft textures (they come from the user's own client jar in the app)
      itemIcons: async () => ({}),
      list: async (id) => players[id] ?? [],
      inventory: async (id, name) => {
        await wait(400)
        const ench = [{ id: 'minecraft:sharpness', level: 5 }, { id: 'minecraft:unbreaking', level: 3 }]
        return {
          player: name,
          found: true,
          savedAt: now() - 3000,
          selectedSlot: 0,
          inventory: [
            { slot: 0, id: 'minecraft:netherite_sword', count: 1, enchantments: ench, customName: L('Экскалибур', 'Excalibur') },
            { slot: 1, id: 'minecraft:diamond_pickaxe', count: 1, damage: 120, enchantments: [{ id: 'minecraft:efficiency', level: 5 }] },
            { slot: 2, id: 'minecraft:bow', count: 1 },
            { slot: 3, id: 'minecraft:cooked_beef', count: 48 },
            { slot: 4, id: 'minecraft:torch', count: 64 },
            { slot: 5, id: 'minecraft:ender_pearl', count: 16 },
            { slot: 6, id: 'minecraft:golden_apple', count: 7 },
            { slot: 7, id: 'minecraft:water_bucket', count: 1 },
            { slot: 8, id: 'minecraft:firework_rocket', count: 64 },
            { slot: 9, id: 'minecraft:oak_log', count: 64 },
            { slot: 10, id: 'minecraft:cobblestone', count: 64 },
            { slot: 12, id: 'minecraft:iron_ingot', count: 37 },
            { slot: 13, id: 'minecraft:diamond', count: 12 },
            { slot: 18, id: 'minecraft:redstone', count: 50 },
            { slot: 22, id: 'minecraft:obsidian', count: 14 },
            { slot: 27, id: 'minecraft:shulker_box', count: 1 },
            { slot: 31, id: 'minecraft:totem_of_undying', count: 1 },
            { slot: 35, id: 'minecraft:arrow', count: 64 }
          ],
          armor: {
            head: { slot: 103, id: 'minecraft:netherite_helmet', count: 1, enchantments: [{ id: 'minecraft:protection', level: 4 }] },
            chest: { slot: 102, id: 'minecraft:elytra', count: 1, damage: 40 },
            legs: { slot: 101, id: 'minecraft:diamond_leggings', count: 1 },
            feet: { slot: 100, id: 'minecraft:netherite_boots', count: 1 }
          },
          offhand: { slot: -106, id: 'minecraft:shield', count: 1 },
          enderChest: [{ slot: 0, id: 'minecraft:diamond_block', count: 32 }, { slot: 1, id: 'minecraft:enchanted_golden_apple', count: 3 }],
          nbt: { DataVersion: 3955, Health: 20, foodLevel: 20, XpLevel: 30, playerGameType: 0, Dimension: 'minecraft:overworld', Pos: [12.5, 71, -40.3], abilities: { flying: 0, mayfly: 0, walkSpeed: 0.1 } }
        }
      },
      rollbackPreview: async (id, name, backupId) => {
        await wait(500)
        const b = (backups[id] ?? []).find((x) => x.id === backupId)
        if (!b) throw new Error(L('Бэкап не найден', 'Backup not found'))
        const was = [
          { slot: 0, id: 'minecraft:netherite_sword', count: 1 },
          { slot: 1, id: 'minecraft:diamond', count: 64 },
          { slot: 2, id: 'minecraft:netherite_pickaxe', count: 1 },
          { slot: 3, id: 'minecraft:golden_apple', count: 12 },
          { slot: 4, id: 'minecraft:totem_of_undying', count: 2 }
        ]
        const back = rolledBack.has(`${id}/${name}`)
        const inv = (items: typeof was) => ({ player: name, found: true, inventory: items, armor: {}, enderChest: [] })
        return {
          player: name,
          uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5',
          backupId,
          backupAt: b.createdAt,
          then: { found: true, items: inv(was), xpLevel: 34, pos: { x: 212, y: -41, z: -88, dimension: 'minecraft:overworld' }, dataVersion: 3955 },
          now: { found: true, items: inv(back ? was : [{ slot: 0, id: 'minecraft:dirt', count: 3 }]), xpLevel: back ? 34 : 0, pos: { x: 0, y: 70, z: 0, dimension: 'minecraft:overworld' }, dataVersion: 3955 },
          missing: back ? [] : [
            { id: 'minecraft:diamond', count: 64 },
            { id: 'minecraft:golden_apple', count: 12 },
            { id: 'minecraft:totem_of_undying', count: 2 },
            { id: 'minecraft:netherite_pickaxe', count: 1 },
            { id: 'minecraft:netherite_sword', count: 1 }
          ],
          online: (players[id] ?? []).some((p) => p.name === name && p.online),
          compatible: true
        }
      },
      rollback: async (id, name, backupId, parts) => {
        if (!(mockCloud.rollbackUntil && mockCloud.rollbackUntil > now())) throw new Error(L('Откат игрока работает по подписке: 200 ⭐ в месяц в Telegram-боте BlockPilot.', 'Player rollback needs the subscription: 200 ⭐ a month in the BlockPilot Telegram bot.'))
        await wait(900)
        const online = (players[id] ?? []).some((p) => p.name === name && p.online)
        if (online) await api.players.action(id, { type: 'kick', player: name, reason: 'Rollback' })
        rolledBack.add(`${id}/${name}`)
        const undo = { id: `${now()}-demo`, player: name, createdAt: now(), backupId, parts }
        rollbackUndos[id] = [undo, ...(rollbackUndos[id] ?? [])]
        pushLog(id, L(`[BlockPilot] Откат игрока ${name} из бэкапа: ${parts.join(', ')}`, `[BlockPilot] Player ${name} rolled back from a backup: ${parts.join(', ')}`), 'info')
        return { undo, kicked: online }
      },
      rollbackUndoList: async (id) => rollbackUndos[id] ?? [],
      rollbackTimeline: async (id, name) => {
        if (!(mockCloud.rollbackUntil && mockCloud.rollbackUntil > now())) throw new Error(L('Это работает по подписке BlockPilot+.', 'This needs the BlockPilot+ subscription.'))
        await wait(700)
        const list = [...(backups[id] ?? [])].sort((a, b) => b.createdAt - a.createdAt).slice(0, 6)
        const back = rolledBack.has(`${id}/${name}`)
        const big = [
          { id: 'minecraft:diamond', count: 64 },
          { id: 'minecraft:golden_apple', count: 12 },
          { id: 'minecraft:totem_of_undying', count: 2 },
          { id: 'minecraft:netherite_pickaxe', count: 1 },
          { id: 'minecraft:netherite_sword', count: 1 }
        ]
        const points = [
          { at: now(), found: true, xpLevel: back ? 34 : 0, lost: back ? [] : big, gained: back ? [] : [{ id: 'minecraft:dirt', count: 3 }], lossScore: back ? 0 : 1300 },
          ...list.map((b, i) => ({
            backupId: b.id,
            at: b.createdAt,
            found: true,
            xpLevel: 34 - i,
            lost: i === 1 ? [{ id: 'minecraft:cooked_beef', count: 12 }] : [],
            gained: i === 0 ? [{ id: 'minecraft:diamond', count: 8 }] : [],
            lossScore: i === 1 ? 12 : 0
          }))
        ]
        return { player: name, points, suggestedBackupId: back ? undefined : list[0]?.id }
      },
      rollbackUndo: async (id, undoId) => {
        const u = (rollbackUndos[id] ?? []).find((x) => x.id === undoId)
        if (!u) throw new Error(L('Копия для отмены не найдена', 'Undo copy not found'))
        rollbackUndos[id] = rollbackUndos[id].filter((x) => x !== u)
        rolledBack.delete(`${id}/${u.player}`)
        return { undo: u, kicked: false }
      },
      action: async (id, a) => {
        const text = JSON.stringify(a)
        pushLog(id, `> ${a.type} ${'player' in a ? a.player : ''}`, 'command')
        if (a.type === 'kick') {
          players[id] = players[id].map((p) => (p.name === a.player ? { ...p, online: false, lastSeen: now() } : p))
          setState(id, { playersOnline: players[id].filter((p) => p.online).length })
          emit('players:changed', { serverId: id, players: players[id] })
          return { ok: true, via: 'rcon', output: `Kicked ${a.player}: ${a.reason || 'Kicked by an operator'}` }
        }
        if (a.type === 'op' || a.type === 'deop') {
          players[id] = players[id].map((p) => (p.name === a.player ? { ...p, op: a.type === 'op', opLevel: a.type === 'op' ? 4 : undefined } : p))
          emit('players:changed', { serverId: id, players: players[id] })
        }
        if (a.type === 'mute' && get(id).config.type !== 'paper') throw new Error(L('В ванильном Minecraft нет мута. Нужен плагин (EssentialsX, LiteBans) на Paper/Spigot/Purpur.', 'Vanilla Minecraft has no mute. You need a plugin (EssentialsX, LiteBans) on Paper/Spigot/Purpur.'))
        return { ok: true, via: 'rcon', output: `${L('Готово', 'Done')} (${text.length > 60 ? a.type : text})` }
      }
    },
    cloud: {
      status: async () => mockCloud,
      acceptConsent: async () => mockCloud,
      decline: async () => undefined,
      refresh: async () => {
        await wait(400)
        return { ...mockCloud, lastSync: now() }
      },
      linkTelegram: async () => void window.open('https://t.me/', '_blank'),
      openBot: async () => void window.open('https://t.me/', '_blank'),
      openRollback: async () => void window.open('https://t.me/', '_blank')
    },
    tools: {
      status: async () => ({ installed: { ...mockTools }, bluemapNeedsAccept: false, bluemapPort: 8100, netherExists: true, endExists: false }),
      install: async (_id, tool) => {
        await wait(900)
        mockTools[tool] = true
        return [`${tool}-1.0.jar`]
      },
      sparkProfile: async () => {
        await wait(2500)
        return 'https://spark.lucko.me/demo'
      },
      chunky: async () => {},
      acceptBluemap: async () => {},
      resetDimension: async () => {}
    },
    telegram: {
      status: async () => mockTg,
      setToken: async () => {
        await wait(600)
        mockTg = { ...mockTg, configured: true, botUsername: 'MyServersBot', polling: true }
        return mockTg
      },
      clear: async () => (mockTg = { configured: false, linked: false, events: mockTg.events, bridge: false, polling: false }),
      link: async () => {
        setTimeout(() => (mockTg = { ...mockTg, linked: true, chatTitle: 'Bogdan' }), 1500)
      },
      setEvents: async (p) => (mockTg = { ...mockTg, events: { ...mockTg.events, ...p } }),
      setBridge: async (on) => (mockTg = { ...mockTg, bridge: on }),
      test: async () => {}
    },
    network: {
      tunnelStatus: async () => mockTunnel,
      tunnelStart: async (id) => {
        const linked = !!mockTunnel.linked
        const port = get(id).state.port
        const online = get(id).state.status === 'online'
        mockTunnel = linked ? { state: 'starting', linked, port, addresses: [], lines: [] } : { state: 'claiming', linked, port, claimUrl: 'https://playit.gg/claim/demo12345', addresses: [], lines: [] }
        emit('tunnel', mockTunnel)
        setTimeout(() => {
          // #tunnellimit: the account has no free place for this computer
          mockTunnel = { state: 'starting', linked: true, port, problem: demoFlag('tunnellimit') ? 'limit' : undefined, addresses: [], lines: ['agent connected'] }
          emit('tunnel', mockTunnel)
        }, linked ? 300 : 2500)
        if (demoFlag('tunnellimit')) return mockTunnel
        setTimeout(() => {
          mockTunnel = { ...mockTunnel, check: online ? 'ok' : 'server-off' }
          emit('tunnel', mockTunnel)
        }, linked ? 2700 : 5300)
        setTimeout(() => {
          mockTunnel = { state: 'running', linked: true, port, check: 'checking', accountStatus: 'guest', addresses: ['brave-fox.gl.joinmc.link', 'brave-fox.gl.at.ply.gg:31000'], bedrockAddress: 'brave-fox.gl.at.ply.gg:31000', lines: ['agent connected', 'tunnel ready'] }
          emit('tunnel', mockTunnel)
        }, linked ? 1200 : 3800)
        return mockTunnel
      },
      tunnelUnlink: async () => {
        mockTunnel = { state: 'off', linked: false, addresses: [], lines: [] }
        emit('tunnel', mockTunnel)
        return mockTunnel
      },
      tunnelStop: async () => {
        mockTunnel = { state: 'off', linked: mockTunnel.linked, addresses: [], lines: [] }
        emit('tunnel', mockTunnel)
        return mockTunnel
      },
      setTunnelAddress: async (id, address) => {
        get(id).config = { ...get(id).config, tunnelAddress: address || undefined }
        emit('servers:changed', servers.map((x) => ({ ...x })))
      },
      addresses: async () => ({ lan: '192.168.1.42', vpn: [{ kind: 'vpn' as const, name: 'Radmin VPN', address: '26.173.96.87' }] }),
      diagnose: async (id) => {
        await wait(900)
        // #noupnp: the second scan pretends the player has just switched UPnP on in the router
        if (netState.scans++ > 0) netState.upnpOn = true
        return netReport(id)
      },
      openPort: async (id) => {
        await wait(700)
        netState.mapped = true
        return netReport(id)
      },
      closePort: async (id) => {
        netState.mapped = false
        return netReport(id)
      },
      checkExternal: async (id) => {
        await wait(1200)
        const port = get(id).state.port
        return netState.mapped && !netState.javaBlocked && !demoFlag('portfail')
          ? { reachable: true, address: `95.24.10.7:${port}`, checkedAt: now() }
          : { reachable: false, address: `95.24.10.7:${port}`, checkedAt: now() }
      },
      allowFirewall: async (id) => {
        await wait(600)
        netState.firewall = true
        return netReport(id)
      },
      unblockJava: async (id) => {
        await wait(600)
        netState.javaBlocked = false
        return netReport(id)
      },
      setAutoOpen: async (id, enabled) => {
        netState.auto = enabled
        if (enabled) netState.mapped = true
        return netReport(id)
      },
      bedrockStatus: async (id) => mockBedrock(id),
      installBedrock: async (id) => {
        await wait(900)
        bedrockInstalled.add(id)
        return mockBedrock(id)
      }
    },
    admin: {
      lists: async (id) => ({
        whitelistEnabled: true,
        whitelist: (players[id] ?? []).filter((p) => p.whitelisted).map((p) => ({ name: p.name, uuid: p.uuid })),
        ops: (players[id] ?? []).filter((p) => p.op).map((p) => ({ name: p.name, uuid: p.uuid, level: p.opLevel ?? 4 })),
        bannedPlayers: (players[id] ?? []).filter((p) => p.banned).map((p) => ({ name: p.name, uuid: p.uuid, reason: p.banReason })),
        bannedIps: [{ ip: '203.0.113.77', reason: L('Спам-боты', 'Spam bots') }]
      }),
      gamerules: async (_id, names) => names.map((n) => ({ name: n, value: /_/.test(n) ? null : n === 'playersSleepingPercentage' ? '100' : ['pvp', 'fallDamage', 'doDaylightCycle', 'doWeatherCycle', 'doMobSpawning', 'naturalRegeneration', 'announceAdvancements', 'showDeathMessages', 'mobGriefing', 'doFireTick', 'doInsomnia'].includes(n) ? 'true' : 'false' })),
      setGamerule: async (_id, name, value) => ({ ok: true, via: 'rcon', output: `Gamerule ${name} is now set to: ${value}` }),
      setServerIcon: async () => undefined,
      setHardcore: async () => undefined,
      setHardcoreWipe: async () => undefined,
      cancelHardcoreWipe: async () => true
    },
    mods: {
      list: async (id) => mods[id] ?? [],
      setEnabled: async (id, _f, fileName, enabled) => {
        mods[id] = mods[id].map((m) => (m.fileName === fileName ? { ...m, enabled, fileName: enabled ? m.fileName.replace(/\.disabled$/, '') : `${m.fileName}.disabled` } : m))
      },
      remove: async (id, _f, fileName) => void (mods[id] = mods[id].filter((m) => m.fileName !== fileName)),
      install: async (id, paths) => {
        for (const p of paths) mods[id].push(mod(p.replace(/\.jar$/, ''), '1.0.0', true, 'fabric', L('Установлено перетаскиванием', 'Installed by drag & drop'), 300_000))
        return paths.map((p) => ({ file: p, status: 'installed' as const }))
      },
      openFolder: async () => undefined,
      reveal: async () => undefined,
      checkUpdates: async (id) => {
        await wait(600)
        return mods[id]
      },
      update: async (id, _f, fileName) => {
        mods[id] = mods[id].map((m) => (m.fileName === fileName && m.update ? { ...m, version: m.update.versionNumber, update: undefined } : m))
      },
      updateAll: async (id) => {
        const n = mods[id].filter((m) => m.update).length
        mods[id] = mods[id].map((m) => (m.update ? { ...m, version: m.update.versionNumber, update: undefined } : m))
        return n
      },
      searchModrinth: async () => {
        await wait(300)
        return [
          { projectId: 'P7dR8mSH', slug: 'fabric-api', title: 'Fabric API', description: 'Lightweight and modular API providing common hooks and intercompatibility measures.', author: 'modmuss50', downloads: 120_000_000, categories: ['fabric', 'library'], installed: true },
          { projectId: 'gvQqBUqZ', slug: 'lithium', title: 'Lithium', description: 'No-compromises game logic optimization mod.', author: 'jellysquid3', downloads: 40_000_000, categories: ['fabric', 'optimization'], installed: true },
          { projectId: 'fALzjamp', slug: 'chunky', title: 'Chunky', description: 'Pre-generates chunks, quickly and efficiently.', author: 'pop4959', downloads: 9_000_000, categories: ['fabric', 'utility'] },
          { projectId: 'Vebnzrzj', slug: 'luckperms', title: 'LuckPerms', description: 'A permissions plugin/mod for Minecraft servers.', author: 'lucko', downloads: 6_000_000, categories: ['management'] },
          { projectId: 'uXXizFIs', slug: 'ferrite-core', title: 'FerriteCore', description: 'Memory usage optimizations.', author: 'malte0811', downloads: 50_000_000, categories: ['optimization'] }
        ]
      },
      installModrinth: async (id, projectId) => {
        await wait(700)
        mods[id].push(mod(projectId === 'fALzjamp' ? 'Chunky' : 'Mod', '1.0.0', true, 'fabric', L('Установлено из Modrinth', 'Installed from Modrinth'), 400_000))
        return ['chunky-1.4.16.jar']
      },
      curseforgeStatus: async () => ({ configured: mockCf, builtin: true }),
      setCurseforgeKey: async (k) => {
        mockCf = !!k
        return { configured: mockCf }
      },
      catalogInfo: async (id) => {
        const plugin = get(id).config.type === 'paper' || get(id).config.type === 'purpur'
        return {
          sources: plugin ? ['modrinth', ...(mockCf ? (['curseforge'] as const) : []), 'hangar', 'spigot'] : ['modrinth', ...(mockCf ? (['curseforge'] as const) : [])],
          categories: {
            modrinth: ['optimization', 'adventure', 'magic', 'technology', 'worldgen', 'mobs', 'food', 'decoration', 'storage', 'utility'],
            hangar: ['admin_tools', 'gameplay', 'protection', 'world_management', 'economy', 'chat'],
            spigot: [],
            curseforge: ['magic', 'technology', 'adventure-and-rpg', 'world-gen']
          }
        }
      },
      searchCatalog: async (_id, q) => {
        await wait(350)
        const base = DEMO_CATALOG[q.source] ?? []
        const hits = base.filter((h) => (!q.query || h.title.toLowerCase().includes(q.query.toLowerCase())) && (!q.category || h.categories.includes(q.category)))
        return { hits: q.offset ? [] : hits, total: hits.length, offset: q.offset }
      },
      featured: async () => {
        await wait(300)
        return [
          { id: 'must', title: L('Без этого никуда', 'Must-haves'), hits: DEMO_CATALOG.modrinth.slice(0, 3) },
          { id: 'rpg', title: L('Магия и RPG', 'Magic & RPG'), hits: DEMO_CATALOG.modrinth.slice(3, 6) }
        ]
      },
      installCatalog: async (_id, _s, projectId) => {
        await wait(900)
        return [`${projectId}.jar`]
      },
      doctor: async () => {
        await wait(500)
        return demoDoctor()
      },
      fixIssues: async () => {
        await wait(1200)
        demoDoctorFixed = true
        return { fixed: ['structure-pool-api-1.2.1+1.21.1-fabric.jar'], failed: [] }
      },
      securityScan: async (id: string) => {
        await wait(900)
        const mods = await (api.mods.list as (id: string) => Promise<{ fileName: string; folder: string; enabled: boolean }[]>)(id)
        const sha = (n: string) => [...n].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').repeat(5)
        const items = mods.map((m, i) => ({
          folder: m.folder,
          fileName: m.fileName,
          sha1: sha(m.fileName),
          enabled: m.enabled,
          risk: (i === 2 ? 'unknown' : 'verified') as 'unknown' | 'verified',
          findings: [],
          projectId: i === 2 ? undefined : 'demo',
          trusted: false
        }))
        if (demoFlag('malware'))
          items.unshift({ folder: 'mods', fileName: 'free-diamonds-1.0.jar', sha1: 'a'.repeat(40), enabled: true, risk: 'danger' as never, findings: [{ kind: 'ioc', level: 'danger', detail: L('скрытый адрес известного вредоноса «85.217.144.130» в dev/neko/Utility.class', 'hidden address of known malware «85.217.144.130» in dev/neko/Utility.class') }] as never, projectId: undefined, trusted: false })
        return { scannedAt: now(), items, host: [], modrinth: 'ok' as const }
      },
      trustJar: async () => undefined
    },
    files: {
      list: async (_id, rel) =>
        FILES[rel] ??
        ['region', 'data', 'playerdata', 'stats', 'level.dat'].map((n, i) => ({ name: n, path: `${rel}/${n}`, isDirectory: i < 4, size: i < 4 ? 0 : 3_420, modifiedAt: now() - 600000 })),
      read: async (_id, rel) => ({
        path: rel,
        size: 1480,
        binary: rel.endsWith('.png') || rel.endsWith('.jar'),
        tooLarge: false,
        content: rel === 'eula.txt' ? 'eula=true\n' : Object.entries(properties).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
      }),
      write: async () => undefined,
      mkdir: async () => undefined,
      createFile: async () => undefined,
      remove: async () => undefined,
      rename: async (_id, rel) => rel,
      reveal: async () => undefined,
      openExternal: async () => undefined,
      importFiles: async (_id, _r, p) => p.length
    },
    properties: {
      get: async () => ({ ...properties }),
      save: async (_id, values) => void Object.assign(properties, values)
    },
    journal: {
      list: async (filter) => {
        const t0 = now()
        const all: import('@shared/access').AuditEntry[] = [
          { id: 'a1', at: t0 - 60_000, action: 'servers.start', category: 'server', source: 'local', serverId: 'smp', serverName: 'Survival SMP', ok: true, result: 'ok' },
          { id: 'a2', at: t0 - 5 * 60_000, action: 'backup.finished', category: 'backups', source: 'system', serverId: 'smp', serverName: 'Survival SMP', ok: true, result: 'warning', error: L('Бэкап создан, но неполный: сервер не подтвердил save-all', 'Backup made but incomplete: save-all not confirmed') },
          { id: 'a3', at: t0 - 22 * 60_000, action: 'telegram.restart', category: 'server', source: 'telegram', serverId: 'sky', serverName: 'Skyblock Season 4', ok: true, result: 'ok' },
          { id: 'a4', at: t0 - 47 * 60_000, action: 'telegram.denied', category: 'security', source: 'telegram', ok: false, result: 'failed', error: 'not the owner of the linked chat', detail: 'command=/stop from=55512' },
          { id: 'a5', at: t0 - 2 * 3600_000, action: 'files.write', category: 'files', source: 'web', username: 'kirill', ip: '95.24.10.7', serverId: 'smp', serverName: 'Survival SMP', ok: true, result: 'ok', detail: 'path=server.properties' },
          { id: 'a6', at: t0 - 3 * 3600_000, action: 'server.crash', category: 'server', source: 'system', serverId: 'mod', serverName: 'Create Modded', ok: false, result: 'failed', error: L('Несовместимые моды: create 0.5.1 требует flywheel', 'Incompatible mods: create 0.5.1 needs flywheel') },
          { id: 'a7', at: t0 - 3 * 3600_000 + 9000, action: 'server.autorestart', category: 'server', source: 'system', serverId: 'mod', serverName: 'Create Modded', ok: true, result: 'ok' },
          { id: 'a8', at: t0 - 26 * 3600_000, action: 'mods.install', category: 'mods', source: 'local', serverId: 'mod', serverName: 'Create Modded', ok: true, result: 'ok', detail: 'mod=sodium' }
        ]
        const f = filter ?? {}
        return all.filter((e) => (!f.category || e.category === f.category) && (!f.result || e.result === f.result) && (!f.source || e.source === f.source) && (!f.serverId || e.serverId === f.serverId) && (!f.from || e.at >= f.from) && (!f.q || JSON.stringify(e).toLowerCase().includes(f.q.toLowerCase())))
      },
      clear: async () => 0,
      export: async (format) => (format === 'json' ? '[]' : 'at,action')
    },
    drive: {
      status: async () => mockDriveStatus(),
      connect: async () => {
        await wait(900)
        mockDrive.connected = true
        return mockDriveStatus()
      },
      disconnect: async () => {
        mockDrive.connected = false
        return mockDriveStatus()
      },
      updateSettings: async (patch) => (mockDrive.settings = { ...mockDrive.settings, ...patch }),
      serverStatus: async (id) => ({ serverId: id, state: mockDrive.connected ? 'ok' : 'idle', at: Date.now() - 42 * 60_000 }),
      list: async () => (mockDrive.connected ? mockDrive.files : []),
      upload: async (id) => {
        for (let i = 0; i <= 10; i++) {
          emit('drive:status', { serverId: id, state: 'uploading', progress: i / 10, fileName: 'manual-now.zip' })
          await wait(150)
        }
        emit('drive:status', { serverId: id, state: 'ok', progress: 1, at: Date.now() })
      },
      download: async () => {
        await wait(800)
        return 'manual/drive-auto.zip'
      },
      remove: async (_id, fileId) => void (mockDrive.files = mockDrive.files.filter((f) => f.id !== fileId))
    },
    vps: {
      status: async () => ({ available: true, saved: mockVps.saved, hasPassword: !!mockVps.password }),
      install: async (input) => {
        const steps: [string, string | undefined, number][] = [
          [L(`Подключение к ${input.user}@${input.host}…`, `Connecting to ${input.user}@${input.host}…`), 'connect', 600],
          [L('Подключено. Отпечаток ключа сервера: SHA256:q2Xk…', 'Connected. Server key fingerprint: SHA256:q2Xk…'), 'check', 300],
          [L('Система: ubuntu 24.04, процессор aarch64, память 23980 МБ', 'System: ubuntu 24.04, CPU aarch64, memory 23980 MB'), 'check', 400],
          [L('Загрузка BlockPilot на сервер (8 файлов)…', 'Uploading BlockPilot to the server (8 files)…'), 'upload', 900],
          [L('Установка Node.js (официальная сборка, проверка SHA-256)…', 'Installing Node.js (official build, SHA-256 checked)…'), 'node', 1200],
          ['Node.js v22.24.0 (/opt/blockpilot/node/bin/node)', undefined, 300],
          [L('Создание службы blockpilot…', 'Creating the blockpilot service…'), 'service', 600],
          [L('Открытие портов в файрволе сервера…', 'Opening ports in the server firewall…'), 'firewall', 400],
          ['iptables: opened 8080 (panel), 25565 (Java), 19132 (Bedrock)', undefined, 300],
          [L(`Проверка панели снаружи: http://${input.host}:8080…`, `Checking the panel from outside: http://${input.host}:8080…`), 'panel', 700],
          [L('Панель открывается ✓', 'The panel opens ✓'), 'done', 100]
        ]
        for (const [line, step, ms] of steps) {
          await wait(ms)
          emit('vps:log', { line, step })
        }
        mockVps.password = mockVps.password ?? 'k7mqx-2pwhd-r9tne-4fbza'
        mockVps.saved = { host: input.host, port: input.port, user: input.user, keyPath: input.keyPath, fingerprint: 'SHA256:q2Xk…', panelUrl: 'http://127.0.0.1:8080', installedAt: now(), reachable: true, os: 'ubuntu 24.04', arch: 'aarch64', memMB: 23980 }
        return { panelUrl: 'http://127.0.0.1:8080', password: mockVps.password, reachable: true, os: 'ubuntu 24.04', arch: 'aarch64', memMB: 23980 }
      },
      password: async () => mockVps.password ?? null,
      resetPassword: async () => (mockVps.password = 'n3vfa-8ckz2-hq7tw-m5ruj'),
      openPanel: async () => {},
      check: async () => true,
      forget: async () => {
        mockVps.saved = undefined
        mockVps.password = undefined
      }
    },
    access: {
      // #web = the 24/7 panel with users (multi-user mode)
      me: async () => ({ multiUser: demoFlag('web'), id: 'local', username: demoFlag('web') ? 'owner' : 'local', displayName: demoFlag('web') ? 'Owner' : '', role: 'owner' as const, servers: '*' as const, extra: [], revoked: [], permissions: [...PERMISSIONS] }),
      users: async () => [],
      updateUser: async () => {
        throw new Error(L('Только в режиме 24/7', 'Only in the 24/7 mode'))
      },
      removeUser: async () => undefined,
      invite: async () => {
        throw new Error(L('Только в режиме 24/7', 'Only in the 24/7 mode'))
      },
      invites: async () => [],
      revokeInvite: async () => {
        throw new Error(L('Только в режиме 24/7', 'Only in the 24/7 mode'))
      },
      sessions: async () => [],
      endSession: async () => undefined,
      endUserSessions: async () => 0,
      audit: async () => [],
      changePassword: async () => undefined,
      twoFactorStatus: async () => ({ enabled: false, recoveryLeft: 0 }),
      twoFactorBegin: async () => ({ secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', uri: 'otpauth://totp/BlockPilot:owner?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=BlockPilot' }),
      twoFactorEnable: async () => ['abcde-fghjk', 'mnpqr-stuvw', 'xyz23-45678', '9abcd-efghj', 'kmnpq-rstuv', 'wxyz2-34567', '89abc-defgh', 'jkmnp-qrstu', 'vwxyz-23456', '789ab-cdefg'],
      twoFactorDisable: async () => undefined,
      twoFactorReset: async () => undefined
    },
    watchdog: (() => {
      const hist = (id: string): WatchdogEvent[] => {
        const s = get(id)
        if (!s.config.watchdog?.enabled) return []
        const n = s.config.name
        return [
          { at: now() - 3600_000, serverId: id, serverName: n, kind: 'recovered', reason: L('сервер не отвечает на порту — 3 проверок подряд', 'the server does not answer on its port — 3 checks in a row'), attempt: 1 },
          { at: now() - 3610_000, serverId: id, serverName: n, kind: 'recovering', reason: L('сервер не отвечает на порту', 'the server does not answer on its port'), attempt: 1 },
          { at: now() - 3620_000, serverId: id, serverName: n, kind: 'problem', reason: L('сервер не отвечает на порту — 3 проверок подряд', 'the server does not answer on its port — 3 checks in a row') }
        ]
      }
      const status = (id: string): WatchdogStatus => {
        const s = get(id)
        const st = s.state.status
        return { health: s.state.health ?? (st === 'online' ? 'healthy' : st === 'starting' ? 'starting' : st === 'crashed' ? 'crashed' : 'offline'), attempts: 0, exhausted: false, lastCheckAt: now(), history: hist(id) }
      }
      return {
        status: async (id: string) => status(id),
        check: async (id: string) => {
          await wait(700)
          return status(id)
        },
        reset: async (id: string) => status(id)
      }
    })(),
    updates: (() => {
      // demo: a Paper build, two Modrinth mods/plugins, spark, Geyser — answers like the real sources
      const state = new Map<string, { check?: UpdateCheck; history: UpdateHistoryEntry[]; pins: string[] }>()
      const of = (id: string) => (state.has(id) ? state.get(id)! : (state.set(id, { history: [], pins: [] }), state.get(id)!))
      const items = (id: string): UpdateItem[] => {
        const s = get(id)
        const v = s.config.version
        const pins = of(id).pins
        const plugins = s.config.type === 'paper' || s.config.type === 'purpur'
        const list: UpdateItem[] = [
          plugins
            ? { key: 'core', category: 'core', name: s.config.type === 'paper' ? 'Paper' : 'Purpur', file: s.config.jarFile, currentVersion: `${v} #118`, availableVersion: `${v} #121`, source: s.config.type === 'paper' ? 'PaperMC' : 'PurpurMC', compatibility: `Minecraft ${v}`, status: 'update', missingDependencies: [], warnings: [], pinned: false, auto: false, checksum: s.config.type === 'paper' ? 'sha256' : 'md5' }
            : { key: 'core', category: 'core', name: s.config.type === 'fabric' ? 'Fabric' : 'Vanilla', file: s.config.jarFile, currentVersion: v, availableVersion: '1.21.11', source: 'Mojang', compatibility: `Minecraft ${v}`, status: 'manual', missingDependencies: [], warnings: [L('Новая версия Minecraft меняет формат мира и требует совместимых модов. Сначала проверьте её на копии сервера.', 'A new Minecraft version changes the world format and needs compatible mods. Test it on a copy of the server first.')], pinned: false, auto: false },
          { key: `${plugins ? 'plugins' : 'mods'}/${plugins ? 'EssentialsX-2.20.1.jar' : 'lithium-0.13.0.jar'}`, category: plugins ? 'plugins' : 'mods', name: plugins ? 'EssentialsX' : 'Lithium', currentVersion: plugins ? '2.20.1' : '0.13.0', availableVersion: plugins ? '2.21.0' : '0.13.1', source: 'Modrinth', compatibility: `Minecraft ${v} · ${plugins ? 'paper' : 'fabric'}`, status: 'update', missingDependencies: [], warnings: [], pinned: false, auto: false, checksum: 'sha1' },
          { key: `${plugins ? 'plugins' : 'mods'}/${plugins ? 'Chunky-1.4.10.jar' : 'sodium-0.6.0.jar'}`, category: plugins ? 'tools' : 'mods', name: plugins ? 'Chunky' : 'Sodium', currentVersion: plugins ? '1.4.10' : '0.6.0', availableVersion: plugins ? '1.4.28' : '0.6.5', source: 'Modrinth', compatibility: `Minecraft ${v}`, status: 'update', missingDependencies: plugins ? [] : ['Fabric API'], warnings: [], pinned: false, auto: false, checksum: 'sha1' },
          { key: `${plugins ? 'plugins' : 'mods'}/spark.jar`, category: 'tools', name: 'spark', currentVersion: '1.10.124', source: 'Modrinth', compatibility: `Minecraft ${v}`, status: 'latest', missingDependencies: [], warnings: [], pinned: false, auto: false },
          ...(plugins ? [{ key: 'bedrock:geyser', category: 'bedrock' as const, name: 'Geyser', file: 'plugins/Geyser-Spigot.jar', currentVersion: '#801', availableVersion: '2.6.2 #812', source: 'GeyserMC', compatibility: L('Последняя версия Minecraft (старым серверам нужен ViaVersion)', 'The latest Minecraft version (older servers need ViaVersion)'), status: 'update' as const, missingDependencies: [], warnings: [], pinned: false, auto: false, checksum: 'sha256' as const }] : [])
        ]
        return list.map((i) => ({ ...i, pinned: pins.includes(i.key), auto: i.status === 'update' && !pins.includes(i.key) && i.missingDependencies.length === 0 }))
      }
      const steps = [L('Проверка', 'Checks'), L('Резервная копия', 'Backup'), L('Загрузка', 'Download'), L('Остановка', 'Stop'), L('Замена файлов', 'Replacing files'), L('Запуск и проверка', 'Start and check')]
      return {
        status: async (id: string) => ({ check: of(id).check, history: of(id).history, busy: false }),
        check: async (id: string) => {
          await wait(900)
          of(id).check = { serverId: id, checkedAt: now(), items: items(id), errors: [] }
          return of(id).check!
        },
        apply: async (id: string, keys: string[], taskId: string) => {
          const st = of(id)
          const chosen = (st.check?.items ?? []).filter((i) => keys.includes(i.key))
          const phases = [L('Проверка места на диске…', 'Checking disk space…'), L('Резервная копия мира…', 'World backup…'), L('Загрузка и проверка контрольных сумм…', 'Downloading and checking checksums…'), L('Остановка сервера…', 'Stopping the server…'), L('Замена файлов…', 'Replacing files…'), L('Запуск сервера и проверка…', 'Starting the server and checking…')]
          for (let i = 0; i < phases.length; i++) {
            emit('progress', { taskId, phase: phases[i], step: i, steps })
            await wait(600)
          }
          const entry: UpdateHistoryEntry = { id: `tx-${now()}`, at: now(), kind: 'update', result: 'ok', items: chosen.map((i) => ({ key: i.key, name: i.name, from: i.currentVersion, to: i.availableVersion, verified: i.checksum ?? 'none' })), backupId: 'manual/manual-demo.zip', canRollback: true }
          st.history.unshift(entry)
          st.check = { serverId: id, checkedAt: now(), items: (st.check?.items ?? []).map((i) => (keys.includes(i.key) ? { ...i, currentVersion: i.availableVersion, status: 'latest' as const, auto: false } : i)), errors: [] }
          emit('progress', { taskId, phase: L('Готово', 'Done'), progress: 1, done: true, step: steps.length, steps })
          return entry
        },
        rollback: async (id: string, txId: string, taskId: string) => {
          const st = of(id)
          const h = st.history.find((x) => x.id === txId)!
          emit('progress', { taskId, phase: L('Возвращаю прежние версии…', 'Restoring the previous versions…'), step: 1, steps: [L('Остановка', 'Stop'), L('Возврат файлов', 'Restoring files')] })
          await wait(900)
          h.canRollback = false
          const entry: UpdateHistoryEntry = { id: `${txId}-rollback`, at: now(), kind: 'rollback', result: 'ok', items: h.items.map((i) => ({ ...i, from: i.to, to: i.from })), canRollback: false }
          st.history.unshift(entry)
          emit('progress', { taskId, phase: L('Готово', 'Done'), progress: 1, done: true, step: 2, steps: [L('Остановка', 'Stop'), L('Возврат файлов', 'Restoring files')] })
          return entry
        },
        setPinned: async (id: string, key: string, pinned: boolean) => {
          const st = of(id)
          st.pins = pinned ? [...new Set([...st.pins, key])] : st.pins.filter((k) => k !== key)
          return st.pins
        },
        clearRecovery: async () => undefined,
        migrationPlan: async (id: string, to: string) => {
          await wait(500)
          const s = get(id)
          return {
            from: s.config.version,
            to,
            type: s.config.type,
            folder: (['paper', 'purpur'].includes(s.config.type) ? 'plugins' : 'mods') as 'plugins' | 'mods',
            blockers: [],
            warnings: [L(`У 1 мод(ов) нет версии для ${to}: их можно выключить на время, иначе сервер скорее всего не запустится.`, `1 mod(s) have no version for ${to}.`)],
            items: [
              { file: 'old-addon.jar', name: 'Old Addon', status: 'missing' as const },
              { file: 'custom.jar', status: 'unknown' as const },
              { file: 'sodium.jar', name: 'Sodium', status: 'update' as const, newVersion: '0.6.13' },
              { file: 'lithium.jar', name: 'Lithium', status: 'update' as const, newVersion: '0.15.3' },
              { file: 'fabric-api.jar', name: 'Fabric API', status: 'update' as const, newVersion: '0.119.2' },
              { file: 'spark.jar', name: 'spark', status: 'ok' as const }
            ]
          }
        },
        migrate: async (_id: string, to: string, disableMissing: boolean, taskId: string) => {
          const steps = [L('Бэкап', 'Backup'), L('Новое ядро', 'New core'), L('Моды и плагины', 'Mods and plugins'), L('Тестовый запуск', 'Test start')]
          for (let i = 0; i < 4; i++) {
            emit('progress', { taskId, phase: steps[i], progress: 0.5, step: i, steps })
            await wait(700)
          }
          emit('progress', { taskId, phase: L('Готово', 'Done'), progress: 1, done: true, step: 4, steps })
          return { ok: true, to, updated: 3, disabled: disableMissing ? 1 : 0 }
        }
      }
    })(),
    world: {
      localWorlds: async () => {
        await wait(400)
        return MOCK_WORLDS
      },
      importLocal: async (_id, path) => {
        await wait(1200)
        const w = MOCK_WORLDS.find((x) => x.path === path)
        return { name: w?.name ?? 'World', version: w?.version, upgraded: w?.version !== '1.21.1', sizeMB: 84, backupId: 'manual/manual-demo.zip' }
      },
      importPick: async () => null,
      exportZip: async () => {
        await wait(900)
        return { path: 'C:\\Users\\Steve\\Desktop\\Survival.zip', sizeMB: 61 }
      },
      exportToGame: async () => {
        await wait(700)
        return { path: 'C:\\Users\\Steve\\AppData\\Roaming\\.minecraft\\saves\\Survival' }
      }
    },
    backups: {
      list: async (id) => [...(backups[id] ?? [])].sort((a, b) => b.createdAt - a.createdAt),
      status: async (id) => backupStatus(id),
      createManual: async (id, comment) => {
        for (let i = 1; i <= 5; i++) {
          emit('backup:status', { ...backupStatus(id), running: true, runningType: 'manual', phase: L('Архивация…', 'Archiving…'), progress: i / 5 })
          await wait(250)
        }
        const b: BackupInfo = { id: `manual/m${Date.now()}.zip`, type: 'manual', fileName: `manual-${Date.now()}.zip`, filePath: '', createdAt: now(), size: 415_000_000, comment, scope: 'worlds', worlds: ['world', 'world_nether', 'world_the_end'] }
        backups[id].push(b)
        emit('backup:status', backupStatus(id))
        return b
      },
      runAutoNow: async (id) => {
        const b: BackupInfo = { id: `auto/a${Date.now()}.zip`, type: 'auto', fileName: `auto-${Date.now()}.zip`, filePath: '', createdAt: now(), size: 418_000_000, scope: 'worlds', worlds: ['world'] }
        backups[id].push(b)
        const autos = backups[id].filter((x) => x.type === 'auto').sort((a, c) => a.createdAt - c.createdAt)
        while (autos.length > get(id).config.backup.maxAutoBackups) {
          const old = autos.shift()!
          backups[id] = backups[id].filter((x) => x !== old)
        }
        nextAuto[id] = now() + get(id).config.backup.intervalMinutes * 60000
        emit('backups:changed', { serverId: id })
        emit('backup:status', backupStatus(id))
        return b
      },
      restore: async () => {
        await wait(800)
      },
      remove: async (id, backupId) => {
        backups[id] = backups[id].filter((b) => b.id !== backupId)
        emit('backup:status', backupStatus(id))
      },
      reveal: async () => undefined,
      updateSettings: async (id, patch) => {
        const s = get(id)
        const backup: BackupSettings = { ...s.config.backup, ...patch }
        s.config = { ...s.config, backup }
        emit('servers:changed', [...servers])
        return backup
      },
      areaPreview: async (id, _backupId, area) => {
        await wait(500)
        const n = (Math.floor(area.x2 / 16) - Math.floor(area.x1 / 16) + 1) * (Math.floor(area.z2 / 16) - Math.floor(area.z1 / 16) + 1)
        return { chunks: n, changed: Math.ceil(n * 0.3), missingInBackup: 0, regionFiles: 1, running: get(id).state.status === 'online' }
      },
      areaRollback: async (id, backupId, area) => {
        if (!(mockCloud.rollbackUntil && mockCloud.rollbackUntil > now())) throw new Error(L('Это работает по подписке BlockPilot+.', 'This needs the BlockPilot+ subscription.'))
        await wait(1200)
        const n = (Math.floor(area.x2 / 16) - Math.floor(area.x1 / 16) + 1) * (Math.floor(area.z2 / 16) - Math.floor(area.z1 / 16) + 1)
        const u = { id: `${now()}-area`, createdAt: now(), backupId, area, chunks: n }
        areaUndos[id] = [u, ...(areaUndos[id] ?? [])]
        pushLog(id, L(`[BlockPilot] Откат участка: X ${area.x1}…${area.x2}, Z ${area.z1}…${area.z2} (${n} чанков)`, `[BlockPilot] Area rollback: X ${area.x1}…${area.x2}, Z ${area.z1}…${area.z2} (${n} chunks)`), 'info')
        return u
      },
      areaUndoList: async (id) => areaUndos[id] ?? [],
      areaUndo: async (id, undoId) => {
        const u = (areaUndos[id] ?? []).find((x) => x.id === undoId)
        if (!u) throw new Error(L('Копия для отмены не найдена', 'Undo copy not found'))
        areaUndos[id] = areaUndos[id].filter((x) => x !== u)
        return u
      }
    }
  }
  return api
}
