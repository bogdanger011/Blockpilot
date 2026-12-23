// «Доктор модов»: finds what would stop a modded server before it starts (missing dependencies, a mod made for
// another Minecraft version, duplicates, declared conflicts) and explains crashes in plain words.
// Fabric/Quilt: fabric.mod.json + nested jars (META-INF/jars). Forge/NeoForge: META-INF/(neoforge.)mods.toml.
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { CrashDiagnosis, ModDoctorReport, ModIssue, ServerType } from '@shared/types'
import { openZip, openZipBuffer, type ZipReader } from './zip'
import { t } from '@shared/i18n'

export interface ModDecl {
  id: string
  name: string
  version: string
  /** jar file name in mods/ ('' for built-ins) */
  file: string
  provides: string[]
  environment: string
  depends: Record<string, string[]>
  breaks: Record<string, string[]>
  /** true for mods bundled inside another jar */
  nested: boolean
}

type Loader = ModDoctorReport['loader']

export function loaderOf(type: ServerType): Loader {
  if (type === 'fabric' || type === 'quilt' || type === 'forge' || type === 'neoforge') return type
  return 'none'
}

// ---------------------------------------------------------------- versions

interface Ver {
  nums: number[]
  pre: string[]
}

export function parseVersion(raw: string): Ver | null {
  const s = raw.trim().replace(/^v/i, '').split('+')[0]
  const m = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]*))?/.exec(s)
  if (!m) return null
  return { nums: m[1].split('.').map(Number), pre: m[2] === undefined ? [] : m[2].split('.') } // "1.21.4-" is below every 1.21.4 pre-release
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return a.localeCompare(b)
  const n = Math.max(x.nums.length, y.nums.length)
  for (let i = 0; i < n; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  // 1.0.0-beta < 1.0.0
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    if (!p || !q) return p ? 1 : -1
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn && Number(p) !== Number(q)) return Number(p) < Number(q) ? -1 : 1
    if (pn !== qn) return pn ? -1 : 1
    if (p !== q) return p < q ? -1 : 1
  }
  return 0
}

/** Upper bound for ~x.y.z (next minor) and ^x.y.z (next major, or next minor for 0.x). */
function bump(v: string, kind: '~' | '^'): string {
  const p = parseVersion(v)
  if (!p) return v
  const n = [...p.nums]
  if (kind === '^' && n[0] !== 0) return `${n[0] + 1}`
  if (n.length < 2) return `${n[0] + 1}`
  return `${n[0]}.${n[1] + 1}`
}

/** Fabric-style predicate ("*", ">=1.2", "~1.21.1", "1.21.x", "^0.16", ">=1 <2") — one string, AND of parts. */
export function matchesFabric(version: string, predicate: string): boolean {
  const pred = predicate.trim()
  if (!pred || pred === '*') return true
  if (!parseVersion(version)) return true // "${version}" and other non-semver versions: do not guess
  return pred.split(/\s+/).every((part) => {
    const m = /^(>=|<=|>|<|=|~|\^)?(.+)$/.exec(part)
    if (!m) return true
    const [, op = '', v] = m
    if (/^[xX*]$/.test(v)) return true
    if (/\.[xX*](\.|$)/.test(v) && (!op || op === '=')) {
      // "26.x" is every 26, "1.21.x" is every 1.21: the last number before the x sets the upper bound
      const base = v.replace(/\.[xX*].*$/, '')
      const next = [...(parseVersion(base)?.nums ?? [])]
      if (!next.length) return true
      next[next.length - 1]++
      return compareVersions(version, base) >= 0 && compareVersions(version, next.join('.')) < 0
    }
    const c = compareVersions(version, v)
    switch (op) {
      case '>=':
        return c >= 0
      case '<=':
        return c <= 0
      case '>':
        return c > 0
      case '<':
        return c < 0
      case '~':
        return c >= 0 && compareVersions(version, bump(v, '~')) < 0
      case '^':
        return c >= 0 && compareVersions(version, bump(v, '^')) < 0
      default:
        return c === 0
    }
  })
}

/** Maven range used by Forge ("[1.21.1,1.22)", "[47,)", "(,1.20.4]") — a bare version means "at least". */
export function matchesMaven(version: string, range: string): boolean {
  const r = range.trim()
  if (!r || r === '*') return true
  if (!parseVersion(version)) return true
  const parts = r.match(/[[(][^\])]*[\])]/g)
  if (!parts) return compareVersions(version, r) >= 0
  return parts.some((p) => {
    const lowIncl = p[0] === '['
    const highIncl = p[p.length - 1] === ']'
    const [lo, hi = lo] = p.slice(1, -1).split(',').map((x) => x.trim())
    if (!p.includes(',')) return compareVersions(version, lo) === 0
    if (lo && (lowIncl ? compareVersions(version, lo) < 0 : compareVersions(version, lo) <= 0)) return false
    if (hi && (highIncl ? compareVersions(version, hi) > 0 : compareVersions(version, hi) >= 0)) return false
    return true
  })
}

// ---------------------------------------------------------------- reading jars

function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String)
  if (v === undefined || v === null) return []
  return [String(v)]
}

function depMap(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw as Record<string, unknown>)) out[k] = asList(v)
  return out
}

function parseJsonLoose(text: string): Record<string, unknown> | null {
  try {
    // some mods put raw newlines/tabs inside strings
    return JSON.parse(text.replace(/^﻿/, '').replace(/[\u0000-\u001f]/g, ' '))
  } catch {
    return null
  }
}

/**
 * quilt.mod.json. Only the presence of required mods is checked: Quilt has its own version rules,
 * and a wrong guess would block a server that works.
 */
export function parseQuiltDecl(text: string, file: string, nested: boolean): { decl: ModDecl; jars: string[] } | null {
  const j = parseJsonLoose(text)
  const q = j?.quilt_loader as Record<string, unknown> | undefined
  if (!q || typeof q.id !== 'string') return null
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
  const idOf = (v: unknown): string | null => {
    const id = typeof v === 'string' ? v : (v as { id?: unknown } | null)?.id
    return typeof id === 'string' ? id.slice(id.indexOf(':') + 1) : null // "group:id"
  }
  const depends: Record<string, string[]> = {}
  for (const d of list(q.depends)) {
    // an inner array is "any of these"; "optional" and "unless" are not a must either
    if (Array.isArray(d) || (d && typeof d === 'object' && ('optional' in d || 'unless' in d))) continue
    const id = idOf(d)
    if (id) depends[id] = ['*']
  }
  const env = (j?.minecraft as { environment?: unknown } | undefined)?.environment
  return {
    decl: {
      id: q.id,
      name: String((q.metadata as { name?: unknown } | undefined)?.name ?? q.id),
      version: String(q.version ?? ''),
      file,
      provides: list(q.provides).map(idOf).filter((x): x is string => !!x),
      environment: typeof env === 'string' ? env : '*',
      depends,
      breaks: {},
      nested
    },
    jars: list(q.jars).filter((x): x is string => typeof x === 'string')
  }
}

async function readFabric(zip: ZipReader, file: string, nested: boolean, depth: number, loader: Loader): Promise<ModDecl[]> {
  if (loader === 'quilt') {
    // Quilt prefers its own file when a jar has both
    const own = parseQuiltDecl((await zip.read('quilt.mod.json', 1024 * 1024))?.toString('utf8') ?? '', file, nested)
    if (own) return [own.decl, ...(await readInner(zip, own.jars, depth, (inner) => readFabric(inner, file, true, depth + 1, loader)))]
  }
  const raw = (await zip.read('fabric.mod.json', 1024 * 1024))?.toString('utf8')
  if (!raw) return []
  const j = parseJsonLoose(raw)
  if (!j || typeof j.id !== 'string') return []
  const decl: ModDecl = {
    id: j.id,
    name: typeof j.name === 'string' ? j.name : j.id,
    version: String(j.version ?? ''),
    file,
    provides: asList(j.provides),
    environment: typeof j.environment === 'string' ? j.environment : '*',
    depends: depMap(j.depends),
    breaks: depMap(j.breaks),
    nested
  }
  const jars = (Array.isArray(j.jars) ? j.jars : []).map((x) => (x as { file?: unknown } | null)?.file)
  return [decl, ...(await readInner(zip, jars, depth, (inner) => readFabric(inner, file, true, depth + 1, loader)))]
}

/** Mods bundled inside a jar (jar-in-jar). */
async function readInner(zip: ZipReader, paths: unknown[], depth: number, read: (inner: ZipReader) => Promise<ModDecl[]>): Promise<ModDecl[]> {
  const out: ModDecl[] = []
  if (depth >= 3) return out
  for (const path of paths) {
    if (typeof path !== 'string' || !path) continue
    try {
      const buf = await zip.read(path, 64 * 1024 * 1024)
      if (!buf) continue
      const inner = await openZipBuffer(buf)
      try {
        out.push(...(await read(inner)))
      } finally {
        inner.close()
      }
    } catch {
      /* broken nested jar: the loader will complain itself */
    }
  }
  return out
}

/** Minimal TOML reader for [[mods]] and [[dependencies.<id>]] tables. */
export function parseModsTomlDecls(text: string, file: string): ModDecl[] {
  const modTables: Record<string, string>[] = []
  const depTables: { owner: string; fields: Record<string, string> }[] = []
  let current: Record<string, string> | null = null
  for (const line of text.split(/\r?\n/)) {
    const l = line.replace(/#.*$/, '').trim()
    if (!l) continue
    const table = /^\[\[\s*([A-Za-z0-9_.-]+)\s*]]$/.exec(l)
    if (table) {
      current = {}
      if (table[1] === 'mods') modTables.push(current)
      else if (table[1].startsWith('dependencies.')) depTables.push({ owner: table[1].slice('dependencies.'.length), fields: current })
      else current = null
      continue
    }
    if (l.startsWith('[')) {
      current = null
      continue
    }
    const kv = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(l)
    if (kv && current) current[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '')
  }
  const mods: ModDecl[] = modTables
    .filter((f) => f.modId)
    .map((f) => ({ id: f.modId, name: f.displayName ?? f.modId, version: f.version ?? '', file, provides: [], environment: '*', depends: {}, breaks: {}, nested: false }))
  for (const d of depTables) {
    const owner = mods.find((m) => m.id === d.owner) ?? mods[0]
    const f = d.fields
    if (!owner || !f.modId) continue
    if ((f.side ?? 'BOTH').toUpperCase() === 'CLIENT') continue
    const range = [f.versionRange ?? '*']
    if (f.type === 'incompatible') owner.breaks[f.modId] = range
    else if (f.mandatory === 'true' || f.type === 'required') owner.depends[f.modId] = range
  }
  return mods
}

async function readForge(zip: ZipReader, file: string, nested: boolean, depth: number, loader: Loader): Promise<ModDecl[]> {
  const out: ModDecl[] = []
  // one jar for both loaders has both files; Forge never reads the NeoForge one
  const toml = (loader === 'neoforge' ? await zip.read('META-INF/neoforge.mods.toml', 1024 * 1024) : null) ?? (await zip.read('META-INF/mods.toml', 1024 * 1024))
  if (toml) {
    const decls = parseModsTomlDecls(toml.toString('utf8'), file)
    // ${file.jarVersion} → Implementation-Version from the manifest
    const manifest = (await zip.read('META-INF/MANIFEST.MF', 256 * 1024))?.toString('utf8') ?? ''
    const impl = /^Implementation-Version:\s*(.+)$/m.exec(manifest)?.[1]?.trim()
    for (const d of decls) {
      if (d.version.includes('${') && impl) d.version = impl
      d.nested = nested
    }
    out.push(...decls)
  }
  // jar-in-jar: libraries such as xaerolib come inside the mod that needs them
  const meta = parseJsonLoose((await zip.read('META-INF/jarjar/metadata.json', 1024 * 1024))?.toString('utf8') ?? '')
  const jars = (Array.isArray(meta?.jars) ? meta.jars : []).map((x) => (x as { path?: unknown } | null)?.path)
  return [...out, ...(await readInner(zip, jars, depth, (inner) => readForge(inner, file, true, depth + 1, loader)))]
}

async function readJar(path: string, file: string, loader: Loader): Promise<ModDecl[]> {
  const zip = await openZip(path)
  try {
    return loader === 'fabric' || loader === 'quilt' ? await readFabric(zip, file, false, 0, loader) : await readForge(zip, file, false, 0, loader)
  } finally {
    zip.close()
  }
}

/** Reads every enabled jar in mods/ (cached by size+mtime). */
export class ModScanner {
  private cache = new Map<string, { key: string; decls: ModDecl[] }>()

  async scan(dir: string, loader: Loader): Promise<ModDecl[]> {
    const modsDir = join(dir, 'mods')
    if (loader === 'none' || !existsSync(modsDir)) return []
    const out: ModDecl[] = []
    for (const f of (await readdir(modsDir)).sort()) {
      if (!/\.jar$/i.test(f)) continue
      const full = join(modsDir, f)
      const st = await stat(full)
      const key = `${loader}:${st.size}:${st.mtimeMs}`
      const c = this.cache.get(full)
      if (c && c.key === key) {
        out.push(...c.decls)
        continue
      }
      let decls: ModDecl[] = []
      try {
        decls = await readJar(full, f, loader)
      } catch {
        decls = []
      }
      this.cache.set(full, { key, decls })
      out.push(...decls)
    }
    return out
  }
}

// ---------------------------------------------------------------- checks

/** Ids every Fabric/Forge game has without a mod jar. */
function builtins(loader: Loader, mcVersion: string): Map<string, string> {
  const m = new Map<string, string>([
    ['minecraft', mcVersion],
    ['java', ''],
    ['fabricloader', ''],
    ['quilt_loader', ''],
    ['fabric', ''],
    ['forge', ''],
    ['neoforge', ''],
    ['javafml', ''],
    ['lowcodefml', ''],
    ['mixinextras', '']
  ])
  if (loader === 'fabric' || loader === 'quilt') {
    m.delete('forge')
    m.delete('neoforge')
  }
  return m
}

const matches = (loader: Loader, version: string, preds: string[]) =>
  preds.length === 0 || preds.some((p) => (loader === 'forge' || loader === 'neoforge' ? matchesMaven(version, p) : matchesFabric(version, p)))

export function checkMods(decls: ModDecl[], loader: Loader, mcVersion: string): ModIssue[] {
  const issues: ModIssue[] = []
  const provided = new Map<string, { version: string; decl?: ModDecl }>()
  for (const [id, v] of builtins(loader, mcVersion)) provided.set(id, { version: v })
  const topByFile = new Map<string, ModDecl>()
  for (const d of decls) if (!d.nested && !topByFile.has(d.file)) topByFile.set(d.file, d)
  const nameOf = (d: ModDecl) => topByFile.get(d.file)?.name ?? d.name

  // duplicates: the same top-level mod id in two jars
  const byId = new Map<string, ModDecl[]>()
  for (const d of decls) if (!d.nested) byId.set(d.id, [...(byId.get(d.id) ?? []), d])
  for (const [id, list] of byId) {
    if (list.length < 2) continue
    issues.push({
      kind: 'duplicate',
      // Fabric and Quilt load the newest copy and start anyway
      severity: loader === 'fabric' || loader === 'quilt' ? 'warning' : 'error',
      modId: id,
      modName: list[0].name,
      requiredBy: [],
      files: list.map((d) => d.file),
      message: t("Мод «{0}» установлен {1} раза: {2}. Оставьте один файл.", list[0].name, list.length, list.map((d) => d.file).join(', ')),
      fixable: true
    })
  }

  const fits = (d: ModDecl) => !d.depends.minecraft || matches(loader, mcVersion, d.depends.minecraft)
  for (const d of decls) {
    const entry = { version: d.version, decl: d }
    for (const id of [d.id, ...d.provides]) {
      const prev = provided.get(id)
      // of the bundled copies the loader takes one made for this Minecraft, then the newest
      const better = !prev?.decl || Number(fits(d)) - Number(fits(prev.decl)) || compareVersions(d.version, prev.version)
      if (better === true || Number(better) > 0) provided.set(id, entry)
    }
  }

  // Fabric and Quilt leave out a bundled mod that does not fit, unless another mod asks for it:
  // Nyf's Spiders for 1.21.1 carries a library for 1.21 and works
  const asked = new Set(decls.flatMap((d) => Object.keys(d.depends).filter((x) => x !== d.id && !d.provides.includes(x))))
  // (when the outer mod does not name a Minecraft version itself, its bundled parts are the only hint)
  const optional = (d: ModDecl) => {
    const outer = topByFile.get(d.file)
    return d.nested && (loader === 'fabric' || loader === 'quilt') && !!outer?.depends.minecraft && fits(outer) && ![d.id, ...d.provides].some((x) => asked.has(x))
  }

  // missing / wrong version — grouped per dependency
  const missing = new Map<string, { preds: Set<string>; by: Set<string> }>()
  const wrong = new Map<string, { preds: Set<string>; by: Set<string>; found: string; decl?: ModDecl }>()
  for (const d of decls) {
    if (d.environment === 'client') continue
    // of several bundled copies the loader takes one: what the others need does not matter
    if (d.nested && provided.get(d.id)?.decl !== d) continue
    if (optional(d)) continue
    for (const [dep, preds] of Object.entries(d.depends)) {
      if (dep === 'java') continue
      const have = provided.get(dep)
      if (!have) {
        const e = missing.get(dep) ?? { preds: new Set(), by: new Set() }
        preds.forEach((p) => e.preds.add(p))
        e.by.add(nameOf(d))
        missing.set(dep, e)
      } else if (have.version && !matches(loader, have.version, preds)) {
        const e = wrong.get(dep) ?? { preds: new Set(), by: new Set(), found: have.version, decl: have.decl }
        preds.forEach((p) => e.preds.add(p))
        e.by.add(nameOf(d))
        wrong.set(dep, e)
      }
    }
    for (const [dep, preds] of Object.entries(d.breaks)) {
      const have = provided.get(dep)
      if (!have || !have.decl || !matches(loader, have.version, preds)) continue
      issues.push({
        kind: 'incompatible',
        severity: 'error',
        modId: dep,
        modName: have.decl.name,
        requiredBy: [nameOf(d)],
        requirement: preds.join(' | '),
        files: [have.decl.file, d.file],
        message: t("«{0}» несовместим с «{1}». Уберите один из них.", nameOf(d), have.decl.name),
        fixable: false
      })
    }
  }
  for (const [dep, e] of missing) {
    issues.push({
      kind: 'missing',
      severity: 'error',
      modId: dep,
      requiredBy: [...e.by],
      requirement: [...e.preds].join(' | ') || '*',
      message: t("Не хватает мода «{0}» — он нужен для: {1}.", dep, [...e.by].join(', ')),
      fixable: true
    })
  }
  for (const [dep, e] of wrong) {
    const isGame = dep === 'minecraft'
    issues.push({
      kind: 'version',
      // the loader refuses to start on any mismatch; our range parser may be wrong about exotic mod versions
      severity: isGame || dep === 'fabricloader' ? 'error' : 'warning',
      modId: dep,
      modName: e.decl?.name,
      requiredBy: [...e.by],
      requirement: [...e.preds].join(' | '),
      found: e.found,
      files: isGame ? decls.filter((d) => !d.nested && e.by.has(nameOf(d))).map((d) => d.file) : e.decl ? [e.decl.file] : [],
      message: isGame
        ? t("{0}: мод сделан для другой версии Minecraft (нужна {1}, у сервера {2}).", [...e.by].join(', '), [...e.preds].join(' | '), e.found)
        : t("{0} требует «{1}» версии {2}, а установлена {3}.", [...e.by].join(', '), e.decl?.name ?? dep, [...e.preds].join(' | '), e.found),
      fixable: !!e.decl?.file || isGame
    })
  }
  return issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1))
}

// ---------------------------------------------------------------- crash logs

const RE_FABRIC_MISSING = /Mod '([^']+)' \(([^)]+)\) \S+ requires (?:version (.+?)|any version) of (?:'([^']+)' \()?([A-Za-z0-9_.-]+)\)?, which is missing!/g
const RE_FABRIC_WRONG = /Mod '([^']+)' \(([^)]+)\) \S+ requires version (.+?) of (?:'([^']+)' \()?([A-Za-z0-9_.-]+)\)?, but only the wrong version is present: (\S+)!/g
const RE_FORGE_MISSING = /Mod ID: '([^']+)', Requested by: '([^']+)', Expected range: '([^']*)', Actual version: '([^']*)'/g

/** The installed mod whose code shows up first in a stack trace ("at knot//wraith.alloyforgery.Recipe…" → alloyforgery). */
export function modInTrace(trace: string, modIds: string[]): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const byName = new Map(modIds.filter((id) => !['minecraft', 'java', 'forge', 'neoforge', 'fabric'].includes(id)).map((id) => [norm(id), id]))
  for (const m of trace.matchAll(/^\s*at (?:\S*\/)?([\w$.]+)\(/gm)) {
    if (/^(?:java|javax|jdk|sun|net\.minecraft|com\.mojang|net\.fabricmc|org\.spongepowered)\./.test(m[1])) continue
    // packages only: the last two parts are the class and the method
    for (const part of m[1].split('.').slice(0, -2)) {
      const id = byName.get(norm(part))
      if (id) return id
    }
  }
  return undefined
}

/** Turns a server log (+ crash report) into a human explanation. Returns null when nothing is recognised. */
export function diagnoseLog(log: string, crashReport?: { name: string; text: string }, modIds: string[] = []): CrashDiagnosis | null {
  const issues: ModIssue[] = []
  const add = (kind: 'missing' | 'version', by: string, dep: string, depName: string | undefined, req: string, found?: string) => {
    const same = issues.find((i) => i.kind === kind && i.modId === dep)
    if (same) {
      if (!same.requiredBy.includes(by)) same.requiredBy.push(by)
      return
    }
    issues.push({
      kind,
      severity: 'error',
      modId: dep,
      modName: depName,
      requiredBy: [by],
      requirement: req || '*',
      found,
      message:
        kind === 'missing'
          ? t("Не хватает мода «{0}» — он нужен для: {1}.", depName ?? dep, by)
          : t("{0} требует «{1}» версии {2}, а установлена {3}.", by, depName ?? dep, req, found ?? '?'),
      fixable: kind === 'missing' || dep !== 'minecraft'
    })
  }
  for (const m of log.matchAll(RE_FABRIC_MISSING)) add('missing', m[1], m[5], m[4], m[3] ?? '*')
  for (const m of log.matchAll(RE_FABRIC_WRONG)) add('version', m[1], m[5], m[4], m[3], m[6])
  for (const m of log.matchAll(RE_FORGE_MISSING)) {
    if (m[4] === '[MISSING]' || m[4] === 'MISSING') add('missing', m[2], m[1], undefined, m[3])
    else add('version', m[2], m[1], undefined, m[3], m[4])
  }
  for (const i of issues) {
    // the issue list of the doctor uses the same text
    i.requiredBy = [...new Set(i.requiredBy)]
    if (i.kind === 'missing') i.message = t("Не хватает мода «{0}» — он нужен для: {1}.", i.modName ?? i.modId, i.requiredBy.join(', '))
  }

  const text = `${log}\n${crashReport?.text ?? ''}`
  const suspects = [...new Set([...text.matchAll(/Suspected Mods?: ([^\n]+)/g)].flatMap((m) => m[1].split(',').map((s) => s.trim())).filter((s) => s && !/^(None|Unknown)$/i.test(s)))]
  const mixinMod = /Mixin apply(?:ing)? for mod ([A-Za-z0-9_.-]+) failed/.exec(text)?.[1] ?? /from mod ([A-Za-z0-9_.-]+) failed injection check/.exec(text)?.[1]
  if (mixinMod && !suspects.includes(mixinMod)) suspects.push(mixinMod)
  // a mod that failed while initialising: Fabric names it in the entrypoint error, Forge/NeoForge in the mod instance error
  for (const m of text.matchAll(/Could not execute entrypoint stage '[^']+' due to errors, provided by '([A-Za-z0-9_.-]+)'/g)) if (!suspects.includes(m[1])) suspects.push(m[1])
  for (const m of text.matchAll(/Failed to create mod instance\. ModID: ([A-Za-z0-9_.-]+)/g)) if (!suspects.includes(m[1])) suspects.push(m[1])
  const startFailed = /Failed to start the minecraft server|Exception in server tick loop|Encountered an unexpected exception/i.test(text)
  const base = { at: Date.now(), suspects, crashReport: crashReport?.name, issues }

  // these name the file, so they come before the general "the loader refused"
  const badJar = /(?:Error analyzing|Error reading|Failed to read|Invalid (?:mod )?file)[^\n]*?([^\\/[\]\n]+\.jar)\b[^\n]*(?:ZipException|zip END header|ZipError|not a (?:zip|jar))/i.exec(text)
  if (badJar) {
    return { ...base, hint: 'mods', title: t("Повреждён файл {0}", badJar[1]), explanation: t("Файл скачался не до конца. Удалите его и поставьте заново из каталога.") }
  }
  if (/Could not create the Java Virtual Machine|Unrecognized (?:VM )?option|Error occurred during initialization of VM/i.test(text) && !/Could not reserve enough space|insufficient memory/i.test(text)) {
    const flag = /(?:Unrecognized (?:VM )?option:?|Improperly specified VM option|Conflicting collector combinations in option list;?|Unsupported VM option)\s*'?([^'\s]+)?/i.exec(text)?.[1]
    return {
      ...base,
      hint: 'unknown',
      title: flag ? t("Java не знает параметр запуска: {0}", flag) : t("Java не приняла параметры запуска"),
      explanation: t("Откройте «Настройки запуска» и уберите лишнее из поля «Дополнительные JVM-флаги», потом запустите сервер снова.")
    }
  }

  const loaderBlocked = /Incompatible mods? found!|Mod resolution failed|Missing or unsupported mandatory dependencies/i.test(text)
  if (issues.length || loaderBlocked) {
    return {
      ...base,
      hint: 'mods',
      title: issues.length ? t("Сервер не запустился: проблемы с модами ({0})", issues.length) : t("Загрузчик модов отказался запускать сервер"),
      explanation: issues.length
        ? t("Каким-то модам не хватает других модов или нужна другая версия. BlockPilot может скачать недостающее с Modrinth.")
        : t("Моды несовместимы между собой. Подробности — в консоли, ищите строки «Incompatible» и «requires».")
    }
  }
  // a mod for the game client on the server: Fabric names it, Forge/NeoForge name the class it tried to load
  const clientOnly =
    /Environment type SERVER is invalid for mod ([A-Za-z0-9_.-]+)/i.exec(text)?.[1] ??
    /Mod ([A-Za-z0-9_.-]+) requires [^\n]*environment[^\n]*client/i.exec(text)?.[1] ??
    (/Attempted to load class net\/minecraft\/client\/[^\s]+ for invalid dist DEDICATED_SERVER/i.test(text) ? suspects[0] ?? '' : undefined)
  if (clientOnly !== undefined) {
    return {
      ...base,
      hint: 'mods',
      title: clientOnly ? t("На сервере мод только для игрока: {0}", clientOnly) : t("На сервере мод только для игрока"),
      explanation: t("Такие моды (миникарты, шейдеры, интерфейс) работают только в игре у игрока. Выключите его во вкладке «Моды» — на сервере он не нужен.")
    }
  }
  const dup = /Found duplicate mods?[^\n]*?(?:Mod ID '|mod id )([A-Za-z0-9_.-]+)/i.exec(text)?.[1] ?? /Duplicate mod(?:s)?(?: ID)?:? ?'?([A-Za-z0-9_.-]+)/i.exec(text)?.[1]
  if (dup) {
    return { ...base, hint: 'mods', title: t("Мод установлен дважды: {0}", dup), explanation: t("В папке mods две версии одного мода. Оставьте одну — новую — а старую удалите.") }
  }
  const pluginDep = /Could not load '[^']*?([^/\\']+\.jar)' in folder[^\n]*\n[^\n]*Unknown\/missing dependency plugins: \[([^\]]+)\]/i.exec(text)
  if (pluginDep) {
    return { ...base, hint: 'unknown', title: t("Плагину {0} не хватает: {1}", pluginDep[1], pluginDep[2]), explanation: t("Установите недостающий плагин во вкладке «Моды и плагины» — без него этот плагин не включится.") }
  }
  const pluginNewer = /Could not load '[^']*?([^/\\']+\.jar)'[^\n]*\n[^\n]*Unsupported API version ([0-9.]+)/i.exec(text)
  if (pluginNewer) {
    return { ...base, hint: 'unknown', title: t("Плагин {0} для более новой версии Minecraft ({1})", pluginNewer[1], pluginNewer[2]), explanation: t("Скачайте версию плагина для вашей версии сервера или обновите сервер: «Обновления» → «Сменить версию Minecraft».") }
  }
  if (/A single server tick took [0-9.]+ seconds|Considering it to be crashed, server will forcibly shutdown/i.test(text)) {
    return { ...base, hint: 'unknown', title: t("Сервер завис и был остановлен"), explanation: t("Один тик длился больше минуты — сервер так не может. Частые причины: огромные фермы, подгрузка новых чанков, тяжёлый мод. Прогрузите мир заранее («Инструменты» → прогрузка) и посмотрите лаги в «Инструментах».") }
  }
  if (/session\.lock|The directory is already locked|Failed to check session lock/i.test(text)) {
    return { ...base, hint: 'unknown', title: t("Мир занят другой программой"), explanation: t("Мир открыт где-то ещё: второй запущенный сервер или одиночная игра с этой папкой. Закройте лишнее и запустите снова.") }
  }
  if (/No space left on device|There is not enough space on the disk/i.test(text)) {
    return { ...base, hint: 'unknown', title: t("Закончилось место на диске"), explanation: t("Освободите место на диске (старые бэкапы во вкладке «Бэкапы» занимают много) и запустите сервер снова.") }
  }
  const brokenJar = /(?:zip END header not found|Error opening zip file|invalid LOC header)[^\n]*?([^/\\\s]+\.jar)?/i.exec(text)
  if (brokenJar) {
    return { ...base, hint: 'mods', title: brokenJar[1] ? t("Повреждён файл {0}", brokenJar[1]) : t("Повреждён файл мода или ядра"), explanation: t("Файл скачался не до конца. Удалите его и поставьте заново из каталога.") }
  }
  // the data of a mod or datapack (recipes, tags, world generation) could not be read: the server exits without a crash report
  const dataFailed = /Failed to load datapacks, can't proceed/i.exec(text)
  if (dataFailed && !/OutOfMemoryError/.test(text)) {
    const mod = modInTrace(text.slice(dataFailed.index), modIds)
    return {
      ...base,
      suspects: mod ? [mod] : suspects,
      hint: 'unknown',
      title: mod ? t("Сервер не запустился из-за мода: {0}", mod) : t("Сервер не запустился: ошибка в данных мода или датапака"),
      explanation: mod
        ? t("Мод не смог загрузить свои данные (рецепты, теги или генерацию мира). Обновите его или выключите во вкладке «Моды» и запустите сервер снова.")
        : t("Не загрузились рецепты, теги или генерация мира. Выключите последний добавленный мод или датапак и запустите сервер снова. Подробности — в консоли после строки «Failed to load datapacks».")
    }
  }
  // the other way round from OutOfMemoryError: Java asked Windows for more than the computer can give
  if (/There is insufficient memory for the Java Runtime|Could not reserve enough space/.test(text)) {
    return { ...base, hint: 'memory', title: t("Компьютеру не хватило памяти для сервера"), explanation: t("Серверу выделено больше ОЗУ, чем сейчас свободно. Уменьшите ОЗУ в «Настройках запуска» или закройте лишние программы.") }
  }
  if (/java\.lang\.OutOfMemoryError/.test(text)) {
    return { ...base, hint: 'memory', title: t("Серверу не хватило памяти"), explanation: t("Увеличьте ОЗУ в настройках запуска (для модовых сборок — 6–8 ГБ) или уберите тяжёлые моды.") }
  }
  // server-ip holds an address this computer does not have now: Radmin VPN or Hamachi is off, or the router gave another one
  if (/Cannot assign requested address/i.test(text)) {
    return { ...base, hint: 'port', title: t("Адреса из server-ip нет на этом компьютере"), explanation: t("В «Свойствах» в поле server-ip вписан адрес, которого сейчас нет: выключен Radmin VPN (адреса 26.x.x.x) или роутер выдал другой IP. Очистите server-ip и запустите сервер снова — друзья и через Radmin зайдут без него.") }
  }
  if (/FAILED TO BIND TO PORT|Address already in use|BindException/i.test(text)) {
    return { ...base, hint: 'port', title: t("Порт сервера уже занят"), explanation: t("Скорее всего, этот же сервер уже запущен, или порт занят другой программой. Закройте лишний java.exe или смените server-port в «Свойствах».") }
  }
  if (/You need to agree to the EULA/.test(text)) {
    return { ...base, hint: 'eula', title: t("Нужно принять Minecraft EULA"), explanation: t("Отметьте согласие с EULA — без этого Minecraft не запускает сервер.") }
  }
  if (/UnsupportedClassVersionError|requires (?:version )?[^\n]*of java|has been compiled by a more recent version of the Java Runtime/i.test(text)) {
    return { ...base, hint: 'java', title: t("Не та версия Java"), explanation: t("Этому серверу или его модам нужна другая Java. Откройте «Настройки запуска» → Java → «Автоматически».") }
  }
  if (/Failed to (?:load|read) level|Exception reading .*level\.dat|Corrupted chunk|Couldn't load chunk/i.test(text)) {
    return { ...base, hint: 'world', title: t("Повреждён мир"), explanation: t("Сервер не смог прочитать мир. Восстановите последний бэкап во вкладке «Бэкапы».") }
  }
  if (suspects.length || crashReport || startFailed) {
    return {
      ...base,
      hint: 'unknown',
      title: suspects.length ? t("Сервер упал, под подозрением: {0}", suspects.join(', ')) : t("Сервер упал"),
      explanation: suspects.length
        ? t("Попробуйте обновить этот мод (вкладка «Моды» → «Обновления») или временно выключить его.")
        : t("Подробности — в crash-report. Если упал после установки мода, выключите последний добавленный.")
    }
  }
  return null
}

/** Newest crash-reports/*.txt written after `since` (ms). */
export async function latestCrashReport(dir: string, since: number): Promise<{ name: string; text: string } | undefined> {
  const d = join(dir, 'crash-reports')
  if (!existsSync(d)) return undefined
  let best: { name: string; mtime: number } | undefined
  for (const f of await readdir(d)) {
    if (!f.endsWith('.txt')) continue
    const st = await stat(join(d, f)).catch(() => null)
    if (st && st.mtimeMs >= since - 2000 && (!best || st.mtimeMs > best.mtime)) best = { name: f, mtime: st.mtimeMs }
  }
  if (!best) return undefined
  const text = await readFile(join(d, best.name), 'utf8').catch(() => '')
  return { name: best.name, text: text.slice(0, 200_000) }
}

// ---------------------------------------------------------------- Modrinth lookup for missing ids

/** Mod ids whose Modrinth project has a different slug. */
const KNOWN_PROJECTS: Record<string, string> = {
  'cloth-config': 'cloth-config',
  'cloth-config2': 'cloth-config',
  architectury: 'architectury-api',
  owo: 'owo-lib',
  'yet_another_config_lib_v3': 'yacl',
  yet_another_config_lib: 'yacl',
  forgeconfigapiport: 'forge-config-api-port',
  'fabric-language-kotlin': 'fabric-language-kotlin',
  kotlinforforge: 'kotlin-for-forge',
  geckolib: 'geckolib',
  trinkets: 'trinkets',
  accessories: 'accessories',
  resourcefullib: 'resourceful-lib',
  balm: 'balm',
  playeranimator: 'playeranimator',
  player_animator: 'playeranimator',
  puzzleslib: 'puzzles-lib',
  moonlight: 'moonlight',
  cristellib: 'cristel-lib',
  terrablender: 'terrablender',
  lithostitched: 'lithostitched',
  'fzzy_config': 'fzzy-config',
  patchouli: 'patchouli',
  modmenu: 'modmenu',
  'cardinal-components': 'cardinal-components-api',
  bookshelf: 'bookshelf-lib',
  'creativecore': 'creativecore',
  'iceberg': 'iceberg',
  'prism': 'prism-lib',
  'collective': 'collective',
  'supermartijn642corelib': 'supermartijn642s-core-lib',
  'supermartijn642configlib': 'supermartijn642s-config-lib',
  'yungsapi': 'yungs-api',
  'citadel': 'citadel',
  'curios': 'curios',
  'jei': 'jei',
  'ftblibrary': 'ftb-library-forge',
  'framework': 'framework',
  'kambrik': 'kambrik',
  'libz': 'libz',
  'midnightlib': 'midnightlib',
  'bclib': 'bclib',
  'polymer-core': 'polymer',
  'polymer': 'polymer',
  'placeholder-api': 'placeholder-api',
  'sgui': 'sgui',
  'ranged_weapon_api': 'ranged-weapon-api',
  'structure_pool_api': 'structure-pool-api',
  'spell_engine': 'spell-engine',
  'spell_power': 'spell-power',
  'bundle_api': 'bundle-api'
}

/** Candidate Modrinth slugs for a mod id, most likely first. */
export function projectCandidates(modId: string): string[] {
  if (/^fabric(-|$)/.test(modId) && !/^fabric-language-kotlin$/.test(modId)) return ['fabric-api']
  if (/^cardinal-components/.test(modId)) return ['cardinal-components-api']
  if (/^polymer/.test(modId)) return ['polymer']
  const out = [KNOWN_PROJECTS[modId], modId, modId.replace(/_/g, '-'), modId.replace(/-/g, '_')].filter((x): x is string => !!x)
  return [...new Set(out)]
}

export function summarize(report: ModDoctorReport): string {
  const e = report.issues.filter((i) => i.severity === 'error').length
  return e ? t("Найдено проблем с модами: {0}", e) : t("С модами всё в порядке")
}
