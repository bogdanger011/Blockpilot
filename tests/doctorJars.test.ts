import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ZipFile } from 'yazl'
import { checkMods, ModScanner } from '../src/main/core/ModDoctor'

// Every case here is a real pack that ran fine while the doctor refused to start it.
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

async function jar(files: Record<string, string | Buffer>): Promise<Buffer> {
  const z = new ZipFile()
  for (const [n, c] of Object.entries(files)) z.addBuffer(Buffer.from(c as string), n)
  z.end()
  const parts: Buffer[] = []
  for await (const c of z.outputStream) parts.push(c as Buffer)
  return Buffer.concat(parts)
}

type Loader = Parameters<typeof checkMods>[1]
async function issues(loader: Loader, mc: string, mods: Record<string, Buffer>) {
  const dir = mkdtempSync(join(tmpdir(), 'bp-doctor-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'mods'))
  for (const [n, b] of Object.entries(mods)) writeFileSync(join(dir, 'mods', n), b)
  return checkMods(await new ModScanner().scan(dir, loader), loader, mc)
}
const toml = (id: string, deps: Record<string, string> = {}) =>
  `[[mods]]\nmodId="${id}"\nversion="1.0"\n` +
  Object.entries(deps).map(([d, r]) => `[[dependencies.${id}]]\nmodId="${d}"\nmandatory=true\ntype="required"\nversionRange="${r}"\nside="BOTH"\n`).join('')
const fabric = (o: object) => JSON.stringify({ schemaVersion: 1, version: '1.0', ...o })

describe('mod doctor on real jar layouts', () => {
  it('sees libraries bundled in a Forge or NeoForge mod (xaerolib in Xaero\'s Minimap)', async () => {
    const files = {
      'META-INF/mods.toml': toml('xaerominimap', { xaerolib: '[1.0,)' }),
      'META-INF/jarjar/metadata.json': JSON.stringify({ jars: [{ path: 'META-INF/jarjar/lib.jar' }] })
    }
    const lib = await jar({ 'META-INF/mods.toml': toml('xaerolib') })
    for (const l of ['forge', 'neoforge'] as const) {
      expect(await issues(l, '1.20.1', { 'x.jar': await jar({ ...files, 'META-INF/jarjar/lib.jar': lib }) })).toEqual([])
      expect((await issues(l, '1.20.1', { 'x.jar': await jar(files) })).map((i) => i.kind)).toEqual(['missing'])
    }
  })

  it('reads the file of its own loader when a jar is made for Forge and NeoForge', async () => {
    const both = { 'a.jar': await jar({ 'META-INF/mods.toml': toml('a', { minecraft: '[1.20.1]' }), 'META-INF/neoforge.mods.toml': toml('a', { minecraft: '[1.21.1]' }) }) }
    expect(await issues('forge', '1.20.1', both)).toEqual([])
    expect(await issues('neoforge', '1.21.1', both)).toEqual([])
    expect((await issues('forge', '1.21.1', both)).map((i) => i.kind)).toEqual(['version'])
  })

  it('reads Quilt mods, so Quilted Fabric API counts as fabric-api', async () => {
    const qfapi = await jar({ 'quilt.mod.json': JSON.stringify({ quilt_loader: { id: 'quilted_fabric_api', version: '4.0', provides: [{ id: 'fabric-api', version: '0.76' }], depends: ['quilt_loader', { id: 'org.x:nice', optional: true }, ['one', 'two']] } }) })
    const mod = await jar({ 'fabric.mod.json': fabric({ id: 'm', depends: { 'fabric-api': '*' } }) })
    expect(await issues('quilt', '1.19.2', { 'q.jar': qfapi, 'm.jar': mod })).toEqual([])
    expect((await issues('quilt', '1.19.2', { 'm.jar': mod })).map((i) => i.modId)).toEqual(['fabric-api'])
  })

  it('takes the bundled copy made for this Minecraft version (Fast Load)', async () => {
    const inner = async (mc: string) => jar({ 'fabric.mod.json': fabric({ id: 'compat', depends: { minecraft: mc } }) })
    const mod = await jar({ 'fabric.mod.json': fabric({ id: 'fastload', jars: [{ file: 'a.jar' }, { file: 'b.jar' }] }), 'a.jar': await inner('1.18.2'), 'b.jar': await inner('1.19.2') })
    expect(await issues('fabric', '1.19.2', { 'f.jar': mod })).toEqual([])
    expect((await issues('fabric', '1.21.1', { 'f.jar': mod })).map((i) => i.kind)).toEqual(['version'])
  })

  it('two copies of a mod stop Forge but only warn on Fabric, which loads the newest', async () => {
    const f = async (v: string) => jar({ 'fabric.mod.json': fabric({ id: 'modmenu', version: v }), 'META-INF/mods.toml': toml('modmenu') })
    const two = { 'a.jar': await f('2.0'), 'b.jar': await f('7.2') }
    expect((await issues('fabric', '1.20.1', two)).map((i) => i.severity)).toEqual(['warning'])
    expect((await issues('forge', '1.20.1', two)).map((i) => i.severity)).toEqual(['error'])
  })
})
