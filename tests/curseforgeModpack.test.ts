// CurseForge modpacks: manifest reading, the server pack path, the file-list path, and mods only the website gives.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yazl from 'yazl'
import { configureEnv, env } from '../src/main/core/env'
import { cfPackTarget, downloadCurseForgeModpack, installCurseForgePack, readCfManifest, searchCurseForgeModpacks, serverPackRoot, type CfManifest } from '../src/main/core/CurseForgeModpack'

const KEY = '$2a$10$abcdefghijklmnopqrstuvABCDEFGHIJ'
const JAR = Buffer.from('PK fake jar')
const SHA1 = createHash('sha1').update(JAR).digest('hex')

function zip(entries: Record<string, string | Buffer>): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'cfzip-'))
  const out = join(dir, 'x.zip')
  const z = new yazl.ZipFile()
  for (const [n, c] of Object.entries(entries)) z.addBuffer(Buffer.isBuffer(c) ? c : Buffer.from(c), n)
  z.end()
  return new Promise((res) => z.outputStream.pipe(createWriteStream(out)).on('close', () => res(readFileSync(out))))
}

const manifest = (files: CfManifest['files']): CfManifest => ({ manifestType: 'minecraftModpack', name: 'Test Pack', version: '2.0', minecraft: { version: '1.20.1', modLoaders: [{ id: 'forge-47.2.0', primary: true }] }, files, overrides: 'overrides' })

let packZip: Buffer
let lastSearch: URLSearchParams | undefined
let serverZip: Buffer
const realFetch = env.fetch
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })

beforeAll(async () => {
  packZip = await zip({ 'manifest.json': JSON.stringify(manifest([{ projectID: 10, fileID: 100, required: true }, { projectID: 20, fileID: 200, required: true }, { projectID: 30, fileID: 300, required: false }])), 'overrides/config/pack.toml': 'a=1' })
  // a server pack wrapped in one top folder, with its own jars and scripts that must not be copied
  serverZip = await zip({ 'Pack-Server-2.0/mods/server-mod.jar': JAR, 'Pack-Server-2.0/config/server.toml': 'b=2', 'Pack-Server-2.0/forge-installer.jar': JAR, 'Pack-Server-2.0/start.sh': 'java -jar', 'Pack-Server-2.0/kubejs/scripts/a.js': '//' })
  configureEnv({
    fetch: async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname.endsWith('forgecdn.net')) {
        const body = url.pathname.endsWith('pack.zip') ? packZip : url.pathname.endsWith('server.zip') ? serverZip : JAR
        return new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } })
      }
      if ((init?.headers as Record<string, string>)?.['x-api-key'] !== KEY) return json({}, 403)
      if (url.pathname === '/v1/categories') return json({ data: [{ id: 4473, name: 'Horror' }, { id: 4475, name: 'Adventure and RPG' }, { id: 4472, name: 'Tech' }] })
      if (url.pathname === '/v1/mods/search') lastSearch = url.searchParams
      if (url.pathname === '/v1/mods/search') return json({ pagination: { totalCount: 1230 }, data: [{ id: 5, slug: 'pack', name: 'Pack', summary: 'A pack', downloadCount: 9, latestFilesIndexes: [{ gameVersion: '1.20.1', modLoader: 1 }] }] })
      if (url.pathname === '/v1/mods/5/files')
        return json({
          data: [
            { id: 51, displayName: 'Pack 2.0', fileName: 'pack.zip', releaseType: 1, fileDate: '2026-01-01', downloadUrl: 'https://edge.forgecdn.net/files/51/pack.zip', gameVersions: ['1.20.1', 'Forge'], serverPackFileId: 52 },
            { id: 52, displayName: 'Pack Server 2.0', fileName: 'server.zip', releaseType: 1, fileDate: '2026-01-01', downloadUrl: 'https://edge.forgecdn.net/files/52/server.zip', gameVersions: ['1.20.1', 'Forge'], isServerPack: true }
          ]
        })
      if (url.pathname === '/v1/mods/5/files/52') return json({ data: { id: 52, displayName: 'Pack Server 2.0', fileName: 'server.zip', releaseType: 1, fileDate: '', downloadUrl: 'https://edge.forgecdn.net/files/52/server.zip', gameVersions: [] } })
      if (url.pathname === '/v1/mods/files' && init?.method === 'POST') {
        const ids = (JSON.parse(String(init.body)) as { fileIds: number[] }).fileIds
        return json({
          data: ids.map((id) =>
            id === 200
              ? { id, modId: 20, displayName: 'Locked Mod', fileName: 'locked.jar', downloadUrl: null, hashes: [] }
              : { id, modId: id / 10, displayName: `Mod ${id}`, fileName: `mod-${id}.jar`, downloadUrl: `https://edge.forgecdn.net/files/${id}/mod-${id}.jar`, hashes: [{ value: SHA1, algo: 1 }] }
          )
        })
      }
      return json({}, 404)
    }
  })
})
afterAll(() => configureEnv({ fetch: realFetch }))

describe('CurseForge modpacks', () => {
  it('reads the loader from the manifest', () => {
    expect(cfPackTarget(manifest([]))).toEqual({ type: 'forge', mcVersion: '1.20.1', loaderVersion: '47.2.0' })
    expect(() => cfPackTarget({ ...manifest([]), minecraft: { version: '1.20.1', modLoaders: [{ id: 'quilt-0.20' }] } })).toThrow(/не поддерживается/)
  })

  it('finds the folder holding mods/ inside a server pack', () => {
    expect(serverPackRoot(['Pack-Server/mods/a.jar', 'Pack-Server/start.sh'])).toBe('Pack-Server/')
    expect(serverPackRoot(['mods/a.jar'])).toBe('')
  })

  it('searches the modpack class with the loaders of the latest files', async () => {
    const page = await searchCurseForgeModpacks(KEY, { query: 'pack' })
    expect(page.total).toBe(1230)
    expect(page.hits[0]).toMatchObject({ source: 'curseforge', projectId: '5', loaders: ['forge'], gameVersions: ['1.20.1'] })
  })

  it('passes theme, sort, version, loader and page to CurseForge', async () => {
    await searchCurseForgeModpacks(KEY, { category: 'horror', sort: 'newest', gameVersion: '1.20.1', loader: 'neoforge', offset: 48 })
    expect(Object.fromEntries(lastSearch!)).toMatchObject({ categoryId: '4473', sortField: '11', gameVersion: '1.20.1', modLoaderType: '6', index: '48', pageSize: '24' })
    // no such category on the site: the theme becomes search words
    await searchCurseForgeModpacks(KEY, { category: 'skyblock' })
    expect(lastSearch!.get('categoryId')).toBeNull()
    expect(lastSearch!.get('searchFilter')).toBe('skyblock')
    // popular with no words: by downloads
    await searchCurseForgeModpacks(KEY, {})
    expect(lastSearch!.get('sortField')).toBe('6')
  })

  it('installs from the author\'s server pack: mods and settings, not its jars and scripts', async () => {
    const pack = await downloadCurseForgeModpack(KEY, '5', () => undefined)
    expect(pack.serverPackFileId).toBe(52)
    expect((await readCfManifest(pack.path)).name).toBe('Test Pack')
    const dir = mkdtempSync(join(tmpdir(), 'cfsrv-'))
    const r = await installCurseForgePack(KEY, '5', pack, dir, () => undefined)
    expect(r.manual).toEqual([])
    expect(readdirSync(join(dir, 'mods'))).toEqual(['server-mod.jar'])
    expect(existsSync(join(dir, 'config', 'server.toml'))).toBe(true)
    expect(existsSync(join(dir, 'kubejs', 'scripts', 'a.js'))).toBe(true)
    expect(existsSync(join(dir, 'forge-installer.jar'))).toBe(false)
    expect(existsSync(join(dir, 'start.sh'))).toBe(false)
  })

  it('without a server pack: downloads the required mods, lists the locked ones, applies overrides', async () => {
    const pack = await downloadCurseForgeModpack(KEY, '5', () => undefined)
    const dir = mkdtempSync(join(tmpdir(), 'cflist-'))
    const r = await installCurseForgePack(KEY, '5', { path: pack.path }, dir, () => undefined)
    expect(readdirSync(join(dir, 'mods'))).toEqual(['mod-100.jar'])
    expect(r.manual).toEqual([{ name: 'Locked Mod', url: 'https://www.curseforge.com/api/v1/mods/20/files/200/download' }])
    expect(readFileSync(join(dir, 'config', 'pack.toml'), 'utf8')).toBe('a=1')
  })
})
