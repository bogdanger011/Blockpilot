// «Сборка для друга»: turns the server's mods folder into a .mrpack the friend imports into Modrinth App / Prism.
// Mods found on Modrinth are referenced by URL + hashes (nothing is re-uploaded); others go into overrides/mods.
// Server-only mods (fabric.mod.json "environment": "server") are left out.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import yazl from 'yazl'
import type { ClientPackResult, ServerType } from '@shared/types'
import { loaderOf, type ModScanner } from './ModDoctor'
import { getJson } from './http'
import { openZip } from './zip'
import { t } from '@shared/i18n'

const MODRINTH = 'https://api.modrinth.com/v2'

function hashFile(path: string, algo: 'sha1' | 'sha512'): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash(algo)
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })
}

/** Loader version of an installed server: Fabric launcher's install.properties, Forge/NeoForge libraries. */
export async function detectLoaderVersion(dir: string, type: ServerType, jarFile: string): Promise<string | undefined> {
  if (type === 'fabric' || type === 'quilt') {
    const jar = join(dir, jarFile)
    if (existsSync(jar)) {
      const z = await openZip(jar).catch(() => null)
      if (z) {
        try {
          const props = (await z.read('install.properties'))?.toString('utf8') ?? ''
          const v = /fabric-loader-version=(\S+)/.exec(props)?.[1]
          if (v) return v
        } finally {
          z.close()
        }
      }
    }
    // older launchers keep the loader in .fabric/server or libraries
    const lib = join(dir, 'libraries', 'net', 'fabricmc', 'fabric-loader')
    const vs = existsSync(lib) ? await readdir(lib) : []
    return vs.sort().pop()
  }
  if (type === 'neoforge') {
    const lib = join(dir, 'libraries', 'net', 'neoforged', 'neoforge')
    return existsSync(lib) ? (await readdir(lib)).sort().pop() : undefined
  }
  if (type === 'forge') {
    const lib = join(dir, 'libraries', 'net', 'minecraftforge', 'forge')
    const v = existsSync(lib) ? (await readdir(lib)).sort().pop() : undefined // "<mc>-<forge>"
    return v?.includes('-') ? v.slice(v.indexOf('-') + 1) : v
  }
  return undefined
}

export interface ClientPackInput {
  dir: string
  type: ServerType
  version: string
  jarFile: string
  name: string
  /** server address shown in the pack summary, e.g. "95.24.10.7:25565" */
  address?: string
}

export async function buildClientPack(input: ClientPackInput, outPath: string, scanner: ModScanner): Promise<ClientPackResult> {
  const loader = loaderOf(input.type)
  if (loader === 'none' || loader === 'quilt') throw new Error(t("Сборка для друга делается для серверов на Fabric, Forge и NeoForge"))
  const modsDir = join(input.dir, 'mods')
  const decls = await scanner.scan(input.dir, loader)
  const serverOnly = new Set(decls.filter((d) => !d.nested && d.environment === 'server').map((d) => d.file))
  const jars = existsSync(modsDir) ? (await readdir(modsDir)).filter((f) => /\.jar$/i.test(f)).sort() : []
  const included = jars.filter((f) => !serverOnly.has(f))

  const hashes = new Map<string, { sha1: string; sha512: string; size: number }>()
  for (const f of included) {
    const full = join(modsDir, f)
    hashes.set(f, { sha1: await hashFile(full, 'sha1'), sha512: await hashFile(full, 'sha512'), size: (await stat(full)).size })
  }
  type V = { files: { url: string; filename: string; hashes: { sha1: string; sha512: string }; size: number }[] }
  let found: Record<string, V> = {}
  if (hashes.size) {
    try {
      found = await getJson<Record<string, V>>(`${MODRINTH}/version_files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hashes: [...hashes.values()].map((h) => h.sha512), algorithm: 'sha512' })
      })
    } catch {
      found = {} // offline: everything goes into overrides
    }
  }

  const files: object[] = []
  const bundled: string[] = []
  for (const f of included) {
    const h = hashes.get(f)!
    const v = found[h.sha512]
    const file = v?.files.find((x) => x.hashes.sha512 === h.sha512)
    if (file) {
      files.push({ path: `mods/${f}`, hashes: { sha1: h.sha1, sha512: h.sha512 }, env: { client: 'required', server: 'required' }, downloads: [file.url], fileSize: h.size })
    } else bundled.push(f)
  }

  const loaderVersion = await detectLoaderVersion(input.dir, input.type, input.jarFile)
  const depKey = loader === 'fabric' ? 'fabric-loader' : loader
  const dependencies: Record<string, string> = { minecraft: input.version }
  if (loaderVersion) dependencies[depKey] = loaderVersion
  else if (loader !== 'fabric') throw new Error(t("Не удалось определить версию {0} на сервере", input.type))
  else dependencies[depKey] = '0.16.14'

  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: new Date().toISOString().slice(0, 10),
    name: input.name,
    summary: input.address ? t("Сборка сервера {0}. Адрес: {1}", input.name, input.address) : t("Сборка сервера {0}", input.name),
    files,
    dependencies
  }
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify(index, null, 1)), 'modrinth.index.json')
  for (const f of bundled) zip.addFile(join(modsDir, f), `overrides/mods/${f}`)
  // servers.dat with the server already in the multiplayer list would need NBT writing; the address is in the summary
  const done = new Promise<void>((resolve, reject) => {
    const out = createWriteStream(outPath)
    out.on('close', () => resolve())
    out.on('error', reject)
    zip.outputStream.pipe(out)
  })
  zip.end()
  await done
  return {
    path: outPath,
    fromModrinth: files.length,
    bundled,
    skippedServerOnly: [...serverOnly],
    loader: `${loader} ${dependencies[depKey]}`,
    minecraft: input.version
  }
}
