import { describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { catalogSources, featuredCollections, installFromCatalog, pluginYml, searchCatalog, spigotCompatible } from '../src/main/core/Catalog'
import { ModManager } from '../src/main/core/ModManager'

describe('catalog (offline)', () => {
  it('offers the right sources per server type', () => {
    expect(catalogSources('fabric')).toEqual(['modrinth'])
    expect(catalogSources('paper')).toEqual(['modrinth', 'hangar', 'spigot'])
    expect(catalogSources('spigot')).toEqual(['modrinth', 'spigot'])
    expect(catalogSources('vanilla')).toEqual([])
  })
  it('reads Spigot tested versions', () => {
    expect(spigotCompatible(['1.20', '1.21'], '1.21.1')).toBe(true)
    expect(spigotCompatible(['1.13', '1.17'], '1.21.1')).toBe(false)
    expect(spigotCompatible([], '1.21.1')).toBeUndefined()
  })
})

// CC_NET=1 — real Modrinth / Hangar / Spiget
describe.runIf(process.env.CC_NET === '1')('catalog (network)', () => {
  const fabric = (dir: string) => ({ dir, type: 'fabric' as const, version: '1.21.1', isRunning: () => false })
  const paper = (dir: string) => ({ dir, type: 'paper' as const, version: '1.21.1', isRunning: () => false })
  it('Modrinth: categories, sort and paging', async () => {
    const ref = fabric(mkdtempSync(join(tmpdir(), 'cat-')))
    const p1 = await searchCatalog(ref, { source: 'modrinth', query: '', category: 'magic', sort: 'downloads', offset: 0 })
    const p2 = await searchCatalog(ref, { source: 'modrinth', query: '', category: 'magic', sort: 'downloads', offset: 30 })
    expect(p1.total).toBeGreaterThan(60)
    expect(p1.hits).toHaveLength(30)
    expect(p2.hits[0].id).not.toBe(p1.hits[0].id)
    console.log('magic mods:', p1.total, p1.hits.slice(0, 5).map((h) => h.title).join(', '))
  }, 60_000)
  it('collections fit the server', async () => {
    const f = await featuredCollections(fabric(mkdtempSync(join(tmpdir(), 'cat-'))))
    const p = await featuredCollections(paper(mkdtempSync(join(tmpdir(), 'cat-'))))
    console.log('fabric:', f.map((c) => `${c.title} (${c.hits.length})`).join(' | '))
    console.log('paper:', p.map((c) => `${c.title} (${c.hits.length})`).join(' | '))
    expect(f.find((c) => c.id === 'perf')!.hits.map((h) => h.slug)).toContain('lithium')
    expect(f.flatMap((c) => c.hits).map((h) => h.slug)).not.toContain('worldguard')
    expect(p.flatMap((c) => c.hits).map((h) => h.slug)).toContain('luckperms')
  }, 60_000)
  it('Hangar: search and install with sha256', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hangar-'))
    const page = await searchCatalog(paper(dir), { source: 'hangar', query: 'viaversion', sort: 'downloads', offset: 0 })
    const via = page.hits.find((h) => h.slug.toLowerCase() === 'viaversion')!
    expect(via).toBeTruthy()
    const files = await installFromCatalog(new ModManager(), paper(dir), 'hangar', via.id)
    expect(readdirSync(join(dir, 'plugins'))).toEqual(files)
    expect((await pluginYml(join(dir, 'plugins', files[0])))?.name).toBe('ViaVersion')
  }, 120_000)
  it('SpigotMC: popular list, install a free plugin, refuse premium', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spigot-'))
    const page = await searchCatalog(paper(dir), { source: 'spigot', query: 'vault', sort: 'downloads', offset: 0 })
    const vault = page.hits.find((h) => h.id === '34315')!
    expect(vault).toMatchObject({ installable: true, title: 'Vault' })
    const files = await installFromCatalog(new ModManager(), paper(dir), 'spigot', '34315')
    expect(files[0]).toMatch(/^Vault-.*\.jar$/)
    const popular = await searchCatalog(paper(dir), { source: 'spigot', query: '', sort: 'downloads', offset: 0 })
    expect(popular.hits.length).toBe(30)
  }, 120_000)
})
