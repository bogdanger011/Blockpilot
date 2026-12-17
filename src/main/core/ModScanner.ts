// Security check of mods and plugins. Minecraft jars run with the full rights of the server process, and
// infected mods have happened (the fractureiser campaign of 2023 hid a downloader in popular mods and stole
// passwords and tokens). This is no antivirus, but it catches what is known and makes the unknown visible:
//
//  1. Modrinth lookup by SHA-1: a file Modrinth distributes (and scans on upload) is marked "verified";
//     only the hashes are sent, the same request the update check makes.
//  2. Inside every jar (and the jars nested in it): known indicators of compromise — addresses and file names
//     of known malware, also when hidden in byte arrays the way fractureiser built its address — and
//     Windows executables or scripts that have no business in a mod.
//  3. Files not distributed by Modrinth that load code from the internet are flagged as suspicious.
//  4. This machine: files known malware leaves behind to start again (persistence).
//
// "danger" blocks starting the server until the file is removed or the owner explicitly trusts it.
import { existsSync } from 'node:fs'
import { readFile, readdir, stat, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ModFinding, ModRisk, ModSecurityItem, ModSecurityReport } from '@shared/types'
import { getJson } from './http'
import { openZip, openZipBuffer, type ZipReader } from './zip'
import { sha1File } from './ModManager'
import { t } from '@shared/i18n'

const MODRINTH = 'https://api.modrinth.com/v2'

/** Strings that only appear in known malware (fractureiser / skyrage stages, their servers and dropped files). */
export const IOC_STRINGS = ['85.217.144.130', '107.189.3.101', 'files-8ie.pages.dev', 'libWebGL64.jar', 'skyrage.de']

/** Windows executables and scripts: a mod or plugin never needs to carry these. */
const EXECUTABLE_RE = /\.(exe|scr|bat|cmd|ps1|vbs|vbe|jse|wsf|msi|com|pif|lnk)$/i

/** Class constants that together mean "fetch code from the internet and run it". */
const REMOTE_LOADING = ['java/net/URLClassLoader', 'defineClass']
const NETWORK = ['java/net/URL', 'openConnection']

const MAX_CLASS = 2 * 1024 * 1024
const MAX_NESTED = 32 * 1024 * 1024
const MAX_BYTES_PER_JAR = 256 * 1024 * 1024

/**
 * Strings a class builds from a byte array (`new byte[]{56, 53, 46, …}` compiles to `bipush 56; bastore` …)
 * — how fractureiser hid its server address from plain text searches. Returns every run of 6+ such bytes.
 */
export function byteArrayStrings(code: Buffer): string[] {
  const out: string[] = []
  let cur: number[] = []
  let last = -100
  for (let i = 0; i + 2 < code.length; i++) {
    // bipush <value> … bastore within a few bytes (dup / index push come between)
    if (code[i] === 0x10 && code[i + 2] === 0x54) {
      if (i - last > 8 && cur.length) {
        if (cur.length >= 6) out.push(String.fromCharCode(...cur))
        cur = []
      }
      cur.push(code[i + 1])
      last = i
      i += 2
    }
  }
  if (cur.length >= 6) out.push(String.fromCharCode(...cur))
  return out
}

/** What a jar contains (recursively for nested jars), without running anything. */
export async function inspectJar(zip: ZipReader, prefix = '', depth = 0, budget = { bytes: MAX_BYTES_PER_JAR }): Promise<ModFinding[]> {
  const findings: ModFinding[] = []
  let remote = false
  let network = false
  for (const [name, entry] of zip.entries) {
    if (name.endsWith('/')) continue
    if (EXECUTABLE_RE.test(name)) findings.push({ kind: 'executable', level: 'danger', detail: t("внутри исполняемый файл Windows: {0}", prefix + name) })
    const isClass = name.endsWith('.class')
    const isNested = /\.jar$/i.test(name) && depth < 2
    if (!isClass && !isNested) continue
    const limit = isNested ? MAX_NESTED : MAX_CLASS
    if (entry.uncompressedSize > limit || budget.bytes <= 0) continue
    const buf = await zip.read(name, limit).catch(() => null)
    if (!buf) continue
    budget.bytes -= buf.length
    if (isNested) {
      const inner = await openZipBuffer(buf).catch(() => null)
      if (!inner) continue
      try {
        findings.push(...(await inspectJar(inner, `${prefix}${name} → `, depth + 1, budget)))
      } finally {
        inner.close()
      }
      continue
    }
    const text = buf.toString('latin1')
    for (const ioc of IOC_STRINGS) if (text.includes(ioc)) findings.push({ kind: 'ioc', level: 'danger', detail: t("признак известного вредоноса «{0}» в {1}", ioc, prefix + name) })
    for (const hidden of byteArrayStrings(buf))
      for (const ioc of IOC_STRINGS) if (hidden.includes(ioc)) findings.push({ kind: 'ioc', level: 'danger', detail: t("скрытый адрес известного вредоноса «{0}» в {1}", ioc, prefix + name) })
    if (REMOTE_LOADING.every((s) => text.includes(s))) remote = true
    if (NETWORK.every((s) => text.includes(s))) network = true
  }
  if (remote && network) findings.push({ kind: 'remote-code', level: 'suspicious', detail: t("{0}умеет скачивать и запускать код из интернета", prefix ? prefix : '') })
  // one finding per detail is enough
  return findings.filter((f, i) => findings.findIndex((g) => g.detail === f.detail) === i)
}

/** Files known malware leaves on a machine to start again after a reboot. */
export function persistencePaths(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const out: string[] = []
  if (process.platform === 'win32') {
    for (const base of [env.LOCALAPPDATA, env.APPDATA].filter(Boolean) as string[]) out.push(join(base, 'Microsoft Edge', 'libWebGL64.jar'))
  } else {
    out.push(join(home, '.config', '.data', 'lib.jar'), join(home, '.config', 'systemd', 'user', 'systemd-utility.service'), '/etc/systemd/system/systemd-utility.service')
  }
  return out
}

export function hostFindings(paths = persistencePaths()): ModFinding[] {
  return paths.filter((p) => existsSync(p)).map((p) => ({ kind: 'host' as const, level: 'danger' as const, detail: t("на этом компьютере найден файл известного вредоноса: {0}", p) }))
}

const worst = (fs: ModFinding[]): ModRisk => (fs.some((f) => f.level === 'danger') ? 'danger' : fs.some((f) => f.level === 'suspicious') ? 'suspicious' : 'unknown')

interface CacheEntry {
  key: string
  sha1: string
  findings: ModFinding[]
}

export interface ScanTarget {
  dir: string
  folders: string[]
  /** SHA-1 of files the owner decided to trust despite a finding. */
  trusted: string[]
}

export class ModScanner {
  private cache = new Map<string, CacheEntry>()
  private loaded: Promise<void>
  private last = new Map<string, ModSecurityReport>()

  constructor(private readonly cacheFile: string) {
    this.loaded = readFile(cacheFile, 'utf8')
      .then((s) => {
        for (const [k, v] of Object.entries(JSON.parse(s) as Record<string, CacheEntry>)) this.cache.set(k, v)
      })
      .catch(() => undefined)
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.cacheFile), { recursive: true })
    const entries = [...this.cache.entries()].slice(-5000)
    await writeFile(this.cacheFile, JSON.stringify(Object.fromEntries(entries)))
  }

  /** The enabled (and disabled) jars of the server's mod and plugin folders. */
  private async files(target: ScanTarget): Promise<{ folder: string; fileName: string; full: string; size: number; mtime: number }[]> {
    const out: { folder: string; fileName: string; full: string; size: number; mtime: number }[] = []
    for (const folder of target.folders) {
      const names = await readdir(join(target.dir, folder)).catch(() => [] as string[])
      for (const fileName of names) {
        if (!/\.jar(\.disabled)?$/i.test(fileName)) continue
        const full = join(target.dir, folder, fileName)
        const st = await stat(full).catch(() => null)
        if (st?.isFile()) out.push({ folder, fileName, full, size: st.size, mtime: st.mtimeMs })
      }
    }
    return out
  }

  private async local(f: { full: string; size: number; mtime: number }): Promise<CacheEntry> {
    const key = `${f.size}:${f.mtime}`
    const hit = this.cache.get(f.full)
    if (hit && hit.key === key) return hit
    const sha1 = await sha1File(f.full)
    let findings: ModFinding[]
    const zip = await openZip(f.full).catch(() => null)
    if (!zip) findings = [{ kind: 'broken', level: 'suspicious', detail: t("файл не открывается как архив jar") }]
    else {
      try {
        findings = await inspectJar(zip)
      } finally {
        zip.close()
      }
    }
    const entry = { key, sha1, findings }
    this.cache.set(f.full, entry)
    return entry
  }

  /**
   * Checks every jar. `online` also asks Modrinth which files it distributes (the start-time check stays
   * offline and uses what an earlier online check learned).
   */
  async scan(serverId: string, target: ScanTarget, o: { online: boolean }): Promise<ModSecurityReport> {
    await this.loaded
    const files = await this.files(target)
    const items: ModSecurityItem[] = []
    for (const f of files) {
      const e = await this.local(f)
      items.push({ folder: f.folder, fileName: f.fileName, sha1: e.sha1, enabled: !/\.disabled$/i.test(f.fileName), risk: worst(e.findings), findings: e.findings, trusted: target.trusted.includes(e.sha1) })
    }
    let modrinth: 'ok' | 'offline' | 'skipped' = 'skipped'
    const previous = this.last.get(serverId)
    if (o.online && items.length) {
      try {
        const hashes = [...new Set(items.map((i) => i.sha1))]
        const res = await getJson<Record<string, { project_id: string }>>(`${MODRINTH}/version_files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hashes, algorithm: 'sha1' })
        })
        for (const i of items) if (res[i.sha1]) i.projectId = res[i.sha1].project_id
        modrinth = 'ok'
      } catch {
        modrinth = 'offline'
      }
    } else if (previous) {
      // remember what Modrinth said last time for files that did not change
      for (const i of items) i.projectId = previous.items.find((p) => p.sha1 === i.sha1)?.projectId
    }
    for (const i of items) {
      if (i.projectId) {
        // distributed by Modrinth: the remote-loading heuristic means nothing there (library loaders are common)
        i.findings = i.findings.filter((f) => f.level === 'danger')
        i.risk = i.findings.length ? 'danger' : 'verified'
      }
    }
    await this.persist().catch(() => undefined)
    const report: ModSecurityReport = { scannedAt: Date.now(), items, host: hostFindings(), modrinth }
    if (o.online || !previous) this.last.set(serverId, report)
    return report
  }

  lastReport(serverId: string): ModSecurityReport | undefined {
    return this.last.get(serverId)
  }

  /** Enabled files with a dangerous finding the owner has not trusted: these stop the server from starting. */
  static blocking(report: ModSecurityReport): ModSecurityItem[] {
    return report.items.filter((i) => i.enabled && i.risk === 'danger' && !i.trusted)
  }
}
