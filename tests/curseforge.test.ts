import { afterAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureEnv, env } from '../src/main/core/env'
import { installCurseForge, searchCurseForge, validateCurseForgeKey } from '../src/main/core/CurseForge'
import { catalogSources } from '../src/main/core/Catalog'

const KEY = '$2a$10$abcdefghijklmnopqrstuvABCDEFGHIJ'
const JAR = Buffer.from('PK fake jar bytes')
const SHA1 = createHash('sha1').update(JAR).digest('hex')
const calls: string[] = []
const realFetch = env.fetch
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })
configureEnv({
  fetch: async (input, init) => {
    const url = new URL(String(input))
    calls.push(url.pathname + url.search)
    if (url.hostname.endsWith('forgecdn.net')) return new Response(JAR, { status: 200, headers: { 'content-length': String(JAR.length) } })
    if ((init?.headers as Record<string, string>)?.['x-api-key'] !== KEY) return json({}, 403)
    if (url.pathname === '/v1/games/432') return json({ data: { id: 432, name: 'Minecraft' } })
    if (url.pathname === '/v1/categories') return json({ data: [{ id: 420, slug: 'magic', classId: 6, parentCategoryId: 6 }] })
    if (url.pathname === '/v1/mods/search')
      return json({
        data: [
          { id: 111, name: 'Cool Mod', slug: 'cool-mod', summary: 'Cool', downloadCount: 5000, authors: [{ name: 'dev' }], logo: { thumbnailUrl: 'https://media.forgecdn.net/x.png' }, categories: [{ slug: 'magic' }], allowModDistribution: true },
          { id: 222, name: 'Locked Mod', slug: 'locked', summary: 'No 3rd party', downloadCount: 10, allowModDistribution: false }
        ],
        pagination: { totalCount: 2 }
      })
    if (url.pathname === '/v1/mods/111/files')
      return json({ data: [{ id: 1, fileName: 'cool-mod-1.0.jar', downloadUrl: 'https://edge.forgecdn.net/files/1/cool-mod-1.0.jar', releaseType: 1, hashes: [{ value: SHA1, algo: 1 }], dependencies: [{ modId: 333, relationType: 3 }, { modId: 444, relationType: 2 }] }] })
    if (url.pathname === '/v1/mods/333/files') return json({ data: [{ id: 3, fileName: 'library-2.0.jar', downloadUrl: 'https://edge.forgecdn.net/files/3/library-2.0.jar', releaseType: 1, hashes: [{ value: SHA1, algo: 1 }] }] })
    if (url.pathname === '/v1/mods/222/files') return json({ data: [{ id: 2, fileName: 'locked.jar', downloadUrl: null, releaseType: 1 }] })
    if (url.pathname === '/v1/mods/555/files') return json({ data: [{ id: 5, fileName: 'bad.jar', downloadUrl: 'https://edge.forgecdn.net/files/5/bad.jar', releaseType: 1, hashes: [{ value: 'a'.repeat(40), algo: 1 }] }] })
    return json({}, 404)
  }
})
afterAll(() => configureEnv({ fetch: realFetch }))

describe('CurseForge', () => {
  it('is offered only with a key', () => {
    expect(catalogSources('fabric')).toEqual(['modrinth'])
    expect(catalogSources('fabric', true)).toEqual(['modrinth', 'curseforge'])
    expect(catalogSources('paper', true)).toEqual(['modrinth', 'curseforge', 'hangar', 'spigot'])
  })
  it('validates the key', async () => {
    await expect(validateCurseForgeKey('short')).rejects.toThrow(/не похоже/)
    await expect(validateCurseForgeKey('$2a$10$wrongwrongwrongwrongwrong')).rejects.toThrow(/отклонил ключ/)
    await expect(validateCurseForgeKey(KEY)).resolves.toBeUndefined()
  })
  it('searches with loader, version, category and marks locked mods', async () => {
    const page = await searchCurseForge(KEY, 'fabric', '1.21.1', { source: 'curseforge', query: 'cool', category: 'magic', sort: 'downloads', offset: 0 })
    const search = calls.find((c) => c.startsWith('/v1/mods/search'))!
    expect(search).toContain('modLoaderType=4')
    expect(search).toContain('gameVersion=1.21.1')
    expect(search).toContain('categoryId=420')
    expect(search).toContain('sortField=6')
    expect(page.hits[0]).toMatchObject({ source: 'curseforge', id: '111', title: 'Cool Mod', installable: true })
    expect(page.hits[1]).toMatchObject({ installable: false })
  })
  it('installs with required dependencies and checks SHA-1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-'))
    const files = await installCurseForge(KEY, 'fabric', '1.21.1', dir, '111')
    expect(files).toEqual(['cool-mod-1.0.jar', 'library-2.0.jar'])
    expect(readdirSync(join(dir, 'mods')).sort()).toEqual(['cool-mod-1.0.jar', 'library-2.0.jar'])
    await expect(installCurseForge(KEY, 'fabric', '1.21.1', dir, '222')).rejects.toThrow(/запретил/)
    await expect(installCurseForge(KEY, 'fabric', '1.21.1', dir, '555')).rejects.toThrow()
    expect(readdirSync(join(dir, 'mods'))).not.toContain('bad.jar')
  })
  it('plugins go to plugins/ without a loader filter', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-'))
    await installCurseForge(KEY, 'paper', '1.21.1', dir, '333')
    expect(readdirSync(join(dir, 'plugins'))).toEqual(['library-2.0.jar'])
    expect(calls.filter((c) => c.startsWith('/v1/mods/333/files')).pop()).not.toContain('modLoaderType')
  })
})
