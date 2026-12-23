// Parses Minecraft server console output (Vanilla / Paper / Spigot / Fabric / Forge formats).
import type { FailedLoginReason, Gamemode, LogLevel } from '@shared/types'

export type LogEvent =
  | { kind: 'uuid'; name: string; uuid: string }
  | { kind: 'login'; name: string; ip: string; x: number; y: number; z: number; world?: string }
  | { kind: 'join'; name: string }
  | { kind: 'leave'; name: string; reason?: string }
  | { kind: 'chat'; name: string; message: string }
  | { kind: 'done'; seconds: number }
  | { kind: 'version'; version: string }
  | { kind: 'listening'; host: string; port: number }
  | { kind: 'stopping' }
  | { kind: 'saved' }
  | { kind: 'rcon-ready'; port: number }
  | { kind: 'eula' }
  /** noAddress: the address in server-ip does not exist on this computer (e.g. Radmin VPN is off) */
  | { kind: 'bind-failed'; noAddress?: boolean }
  | { kind: 'cant-keep-up'; ms: number; ticks: number }
  | { kind: 'gamemode'; name: string; mode: Gamemode }
  | { kind: 'bedrock'; name: string }
  | { kind: 'player-command'; name: string; command: string }
  /** The server needs another Java major (too old, or legacy Forge on a too new Java). */
  | { kind: 'java-mismatch'; required: number }
  /** Someone was turned away at login: no licence (TLauncher…), not on the whitelist, or another game version. */
  | { kind: 'login-failed'; name?: string; reason: FailedLoginReason; need?: string }
  /** A Paper/Spigot plugin failed to enable (the server keeps running without it). */
  | { kind: 'plugin-failed'; name: string; version: string }
  /** A vanilla death message ("Steve was slain by Zombie"). Only a hint: hardcore checks the player's real state. */
  | { kind: 'death'; name: string; message: string }

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]/g
const SECTION_RE = /§[0-9a-fk-orx]/gi
const LEVEL_RE = /(?:\/|\s|\[)(INFO|WARN|WARNING|ERROR|SEVERE|FATAL|DEBUG|TRACE)\]/

export function stripFormatting(text: string): string {
  return text.replace(ANSI_RE, '').replace(SECTION_RE, '').replace(/\r$/, '')
}

/** Returns the log level of a console line; continuation lines (stack traces) inherit `prev`. */
export function classifyLine(line: string, prev: LogLevel = 'info'): LogLevel {
  const head = line.slice(0, 160)
  const m = LEVEL_RE.exec(head)
  if (m && line.startsWith('[')) {
    const lvl = m[1]
    if (lvl === 'WARN' || lvl === 'WARNING') return 'warn'
    if (lvl === 'ERROR' || lvl === 'SEVERE' || lvl === 'FATAL') return 'error'
    if (lvl === 'DEBUG' || lvl === 'TRACE') return 'debug'
    const msg = extractMessage(line)
    if (/^(?:\[Not Secure\] )?<[^>]+> /.test(msg)) return 'chat'
    return 'info'
  }
  if (/^\s+at |^Caused by:|^\s*\.\.\. \d+ more|^[a-z]+(\.[a-zA-Z_$][\w$]*)+(Exception|Error)\b/.test(line)) {
    return prev === 'warn' ? 'warn' : 'error'
  }
  if (!line.startsWith('[') && (prev === 'error' || prev === 'warn')) return prev
  return 'info'
}

/**
 * Text after the `[time] [thread/LEVEL]: ` prefix. Minecraft 26.x also prefixes system messages
 * ("System chat: Steve joined the game", deaths, advancements): that is dropped too.
 */
export function extractMessage(line: string): string {
  if (!line.startsWith('[')) return line
  const idx = line.indexOf(']: ')
  const msg = idx >= 0 ? line.slice(idx + 3) : line
  return msg.startsWith('System chat: ') ? msg.slice(13) : msg
}

const GAMEMODES: Record<string, Gamemode> = {
  survival: 'survival',
  creative: 'creative',
  adventure: 'adventure',
  spectator: 'spectator'
}

/** Splits "127.0.0.1:54321" / "[0:0:0:0:0:0:0:1]:5555" / "/1.2.3.4:5" into an IP. */
export function parseAddress(raw: string): string {
  let a = raw.replace(/^\//, '').trim()
  if (a.startsWith('[')) {
    const end = a.indexOf(']')
    return end > 0 ? a.slice(1, end) : a
  }
  const colons = (a.match(/:/g) ?? []).length
  if (colons === 1) a = a.slice(0, a.lastIndexOf(':'))
  else if (colons > 1 && /:\d+$/.test(a) && a.includes('.')) a = a.slice(0, a.lastIndexOf(':'))
  return a.replace(/%.*$/, '')
}

/** The verbs of vanilla death messages (en_us "death.*"); "was …" covers most of them. */
const DEATH_RE =
  /^([A-Za-z0-9_]{1,32}) (?:was |died|drowned|blew up|fell |hit the ground|burned to death|went up in flames|went off with a bang|tried to swim in lava|starved to death|suffocated|withered away|froze to death|experienced kinetic energy|discovered the floor was lava|walked into|didn't want to live|left the confines|is no more)/

const LOGIN_FAILED_RE =
  /^(?!(?:\[Not Secure\] )?<)(?:Disconnecting )?(.*?)(?::| lost connection:) (Failed to verify username|You are not white-?listed on this server|Outdated client|Outdated server|Incompatible client)(.*)$/i

/** "Steve (/1.2.3.4:5)", "com.mojang.authlib.GameProfile@1a[id=<null>,name=Steve,…] (/…)", "/1.2.3.4:5" → the nick, if any. */
function loginName(who: string): string | undefined {
  const profile = /name=([A-Za-z0-9_.*]{1,32})[,\]]/.exec(who)
  if (profile) return profile[1]
  const plain = /^([A-Za-z0-9_.*]{1,32})(?: \(|$)/.exec(who.trim())
  return plain ? plain[1] : undefined
}

function loginFailed(m: RegExpExecArray): LogEvent {
  const what = m[2].toLowerCase()
  const reason: FailedLoginReason = what.startsWith('failed') ? 'auth' : what.includes('listed') ? 'whitelist' : 'version'
  const need = reason === 'version' ? /(?:Please use|I'm still on) ([\w.\- ]+?)!?\s*$/i.exec(m[3])?.[1] : undefined
  return { kind: 'login-failed', name: loginName(m[1]), reason, ...(need ? { need } : {}) }
}

const PATTERNS: [RegExp, (m: RegExpExecArray) => LogEvent | null][] = [
  // before "lost connection", which would otherwise read it as an ordinary leave
  [LOGIN_FAILED_RE, loginFailed],
  [/^Error occurred while enabling (\S+) v(\S+)/, (m) => ({ kind: 'plugin-failed', name: m[1], version: m[2] })],
  [/^UUID of player (\S+) is ([0-9a-fA-F-]{32,36})/, (m) => ({ kind: 'uuid', name: m[1], uuid: m[2].toLowerCase() })],
  [
    /^(\S+?)\[(.+?)\] logged in with entity id -?\d+ at \((?:\[([^\]]+)\])?\s*(-?[\d.E-]+), (-?[\d.E-]+), (-?[\d.E-]+)\)/,
    (m) => ({
      kind: 'login',
      name: m[1],
      ip: parseAddress(m[2]),
      world: m[3],
      x: Number(m[4]),
      y: Number(m[5]),
      z: Number(m[6])
    })
  ],
  [/^(\S+?)(?: \(formerly known as \S+\))? joined the game/, (m) => ({ kind: 'join', name: m[1] })],
  [/^(\S+?) left the game/, (m) => ({ kind: 'leave', name: m[1] })],
  [/^(\S+?) lost connection: (.*)$/, (m) => ({ kind: 'leave', name: m[1], reason: m[2] })],
  [/^(?:\[Not Secure\] )?<([^>]+)> (.*)$/, (m) => ({ kind: 'chat', name: m[1], message: m[2] })],
  [/^Done \(([\d.,]+)s\)!/, (m) => ({ kind: 'done', seconds: Number(m[1].replace(',', '.')) })],
  [/^Starting minecraft server version (\S+)/, (m) => ({ kind: 'version', version: m[1] })],
  [
    /^Starting Minecraft server on (\S*):(\d+)/,
    (m) => ({ kind: 'listening', host: m[1] === '*' ? '' : m[1], port: Number(m[2]) })
  ],
  [/^Stopping (the )?server/, () => ({ kind: 'stopping' })],
  [/^(?:\[[^\]]*: )?Saved the (?:game|world)/, () => ({ kind: 'saved' })],
  [/^RCON running on (\S+):(\d+)/, (m) => ({ kind: 'rcon-ready', port: Number(m[2]) })],
  [/^You need to agree to the EULA/, () => ({ kind: 'eula' })],
  [/The exception was: .*Cannot assign requested address/i, () => ({ kind: 'bind-failed', noAddress: true })],
  [/FAILED TO BIND TO PORT/i, () => ({ kind: 'bind-failed' })],
  [
    /^Can't keep up! Is the server overloaded\? Running (\d+)ms or (\d+) ticks behind/,
    (m) => ({ kind: 'cant-keep-up', ms: Number(m[1]), ticks: Number(m[2]) })
  ],
  [
    /^\[(\S+?): Set own game mode to (\w+) Mode\]/,
    (m) => {
      const mode = GAMEMODES[m[2].toLowerCase()]
      return mode ? { kind: 'gamemode', name: m[1], mode } : null
    }
  ],
  [
    /^(?:\[[^\]]+: )?Set (\S+?)'s game mode to (\w+) Mode/,
    (m) => {
      const mode = GAMEMODES[m[2].toLowerCase()]
      return mode ? { kind: 'gamemode', name: m[1], mode } : null
    }
  ],
  [/^(?:\[floodgate\] )?Floodgate player logged in as (\S+)/i, (m) => ({ kind: 'bedrock', name: m[1] })],
  [/^(\S+?) issued server command: (.*)$/, (m) => ({ kind: 'player-command', name: m[1], command: m[2] })],
  [
    // UnsupportedClassVersionError: … (class file version 65.0), this version … only recognizes … up to 52.0
    /class file version (\d+)(?:\.\d+)?\), this version of the Java Runtime only recognizes class file versions up to/,
    (m) => ({ kind: 'java-mismatch', required: Number(m[1]) - 44 })
  ],
  // Forge ≤1.16 on Java 9+
  [/AppClassLoader cannot be cast to (?:class )?java\.net\.URLClassLoader/, () => ({ kind: 'java-mismatch', required: 8 })],
  [/(?:requires|needs) (?:at least |running the server with )?Java (\d{1,2})\b/i, (m) => ({ kind: 'java-mismatch', required: Number(m[1]) })],
  // last: every other line that starts with a nick is matched above (joined, left, lost connection, issued…)
  [DEATH_RE, (m) => ({ kind: 'death', name: m[1], message: m.input.slice(0, 200) })]
]

/** The feedback of /stop: "Stopping the server", from a player or RCON "[Steve: Stopping the server]". */
export function isStopCommand(line: string): boolean {
  return /^(?:\[[^\]]+: )?Stopping the server/.test(extractMessage(line))
}

/** Lines the server prints when it goes down because of an error (chat starts with "<nick>" and never matches). */
export function isFatalLine(line: string): boolean {
  return /^(?:Encountered an unexpected exception|Exception in server tick loop|Failed to start the minecraft server|Failed to load datapacks, can't proceed|(?:\*+ )?FAILED TO BIND TO PORT|This crash report has been saved to)/i.test(extractMessage(line))
}

export function parseEvent(line: string): LogEvent | null {
  const msg = extractMessage(line)
  for (const [re, build] of PATTERNS) {
    const m = re.exec(msg)
    if (m) return build(m)
  }
  return null
}

/** Floodgate/Geyser players use a `.` prefix or the 00000000-0000-0000-… UUID range. */
export function isBedrockPlayer(name: string, uuid?: string): boolean {
  return name.startsWith('.') || name.startsWith('*') || (uuid?.startsWith('00000000-0000-0000') ?? false)
}
