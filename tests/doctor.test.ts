import { describe, expect, it } from 'vitest'
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkMods, compareVersions, diagnoseLog, matchesFabric, matchesMaven, parseModsTomlDecls, projectCandidates, type ModDecl } from '../src/main/core/ModDoctor'

const decl = (id: string, version: string, depends: Record<string, string[]> = {}, extra: Partial<ModDecl> = {}): ModDecl => ({
  id, name: id, version, file: `${id}.jar`, provides: [], environment: '*', depends, breaks: {}, nested: false, ...extra
})

describe('version matching', () => {
  it('compares semver-ish versions', () => {
    expect(compareVersions('1.21.1', '1.21')).toBe(1)
    expect(compareVersions('0.16.0-beta.2', '0.16.0')).toBe(-1)
    expect(compareVersions('3.1.3+1.21.1', '3.1.3')).toBe(0)
  })
  it('fabric predicates', () => {
    expect(matchesFabric('1.21.1', '~1.21.1')).toBe(true)
    expect(matchesFabric('1.21.4', '~1.21.1')).toBe(true)
    expect(matchesFabric('1.22', '~1.21.1')).toBe(false)
    expect(matchesFabric('1.21.1', '1.21.x')).toBe(true)
    expect(matchesFabric('1.22', '1.21.x')).toBe(false)
    // MixinTrace says "26.x": the doctor used to block the start of a 26.2 server because of it
    expect(matchesFabric('26.2', '26.x')).toBe(true)
    expect(matchesFabric('26.2.1', '=26.x')).toBe(true)
    expect(matchesFabric('27.1', '26.x')).toBe(false)
    expect(matchesFabric('1.21.11', '26.x')).toBe(false)
    expect(matchesFabric('1.21.1', '1.x.x')).toBe(true)
    expect(matchesFabric('26.2', 'x')).toBe(true)
    // a trailing "-" is below every pre-release
    expect(matchesFabric('1.21.4', '>1.21.4-')).toBe(true)
    expect(matchesFabric('5.0.0-beta.1', '^5.0.0-')).toBe(true)
    expect(matchesFabric('1.21.1', '>=1.21- <1.21.1-')).toBe(false)
    expect(matchesFabric('1.20.6', '>=1.21')).toBe(false)
    expect(matchesFabric('0.16.9', '>=0.16.0 <0.17')).toBe(true)
    expect(matchesFabric('1.21.1', '1.21.4')).toBe(false)
    expect(matchesFabric('${version}', '>=2')).toBe(true)
  })
  it('maven ranges (Forge)', () => {
    expect(matchesMaven('1.21.1', '[1.21.1,1.22)')).toBe(true)
    expect(matchesMaven('1.22', '[1.21.1,1.22)')).toBe(false)
    expect(matchesMaven('47.2.0', '[47,)')).toBe(true)
    expect(matchesMaven('1.20.1', '[1.21]')).toBe(false)
  })
})

describe('mods.toml', () => {
  it('reads mandatory dependencies and ignores client-only and optional ones', () => {
    const decls = parseModsTomlDecls(`modLoader="javafml"
[[mods]]
modId="create"
version="6.0.4"
displayName="Create"
[[dependencies.create]]
modId="neoforge"
type="required"
versionRange="[21.1,)"
[[dependencies.create]]
modId="flywheel"
type="required"
versionRange="[1.0,)"
[[dependencies.create]]
modId="jei"
type="optional"
[[dependencies.create]]
modId="sodium"
mandatory=true
side="CLIENT"
`, 'create.jar')
    expect(decls).toHaveLength(1)
    expect(Object.keys(decls[0].depends).sort()).toEqual(['flywheel', 'neoforge'])
  })
})

describe('checkMods', () => {
  it('finds a missing dependency and groups who needs it', () => {
    const issues = checkMods([decl('wizards', '3.1.3', { structure_pool_api: ['*'], minecraft: ['1.21.1'] }), decl('archers', '3.1.3', { structure_pool_api: ['*'] })], 'fabric', '1.21.1')
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ kind: 'missing', modId: 'structure_pool_api', requiredBy: ['wizards', 'archers'], fixable: true })
  })
  it('accepts deps provided by nested jars and "provides"', () => {
    const issues = checkMods([
      decl('fabric-api', '0.116.7', {}),
      decl('fabric-networking-api-v1', '4.0.0', {}, { nested: true, file: 'fabric-api.jar' }),
      decl('a', '1', { 'fabric-networking-api-v1': ['*'], cloth: ['*'] }),
      decl('cloth-config', '15', {}, { provides: ['cloth'] })
    ], 'fabric', '1.21.1')
    expect(issues).toEqual([])
  })
  it('reports a mod made for another Minecraft version and duplicates', () => {
    const issues = checkMods([decl('old', '1.0', { minecraft: ['1.20.1'] }), decl('dup', '1.0'), { ...decl('dup', '1.1'), file: 'dup-1.1.jar' }], 'fabric', '1.21.1')
    expect(issues.map((i) => i.kind).sort()).toEqual(['duplicate', 'version'])
    expect(issues.find((i) => i.kind === 'version')).toMatchObject({ modId: 'minecraft', severity: 'error', files: ['old.jar'] })
  })
  it('Fabric skips a bundled library that does not fit, so it is no reason to block the start', () => {
    // Nyf's Spiders 3.0.2: made for 1.21.1, carries forgeconfigapiport for 1.21
    const mods = (needs: Record<string, string[]>) => [
      decl('nyfsspiders', '3.0.2', { minecraft: ['1.21.1'], ...needs }),
      decl('forgeconfigapiport', '21.0.0', { minecraft: ['1.21'] }, { nested: true, file: 'nyfsspiders.jar' })
    ]
    expect(checkMods(mods({}), 'fabric', '1.21.1')).toEqual([])
    // asked for by a mod, it must load: that is a real problem
    expect(checkMods(mods({ forgeconfigapiport: ['*'] }), 'fabric', '1.21.1')).toHaveLength(1)
  })
  it('ignores client-only mods (the loader does not load them on a server)', () => {
    expect(checkMods([decl('sodium', '0.6', { something_client: ['*'] }, { environment: 'client' })], 'fabric', '1.21.1')).toEqual([])
  })
})

describe('crash log diagnosis', () => {
  it('names the mod whose data stopped the start', () => {
    const log = `[main/WARN]: Failed to load datapacks, can't proceed with server load. You can either fix your datapacks or reset to vanilla with --safeMode
java.util.concurrent.ExecutionException: java.lang.ArrayIndexOutOfBoundsException: Index 0 out of bounds for length 0
\tat java.base/java.util.concurrent.CompletableFuture.reportGet(CompletableFuture.java:396) ~[?:?]
\tat knot//net.minecraft.class_1863.method_20705(class_1863.java:72)
\tat knot//wraith.alloyforgery.recipe.AlloyForgeRecipe.bind(AlloyForgeRecipe.java:91)`
    expect(diagnoseLog(log, undefined, ['fabric-api', 'alloy_forgery'])).toMatchObject({ title: expect.stringContaining('alloy_forgery'), suspects: ['alloy_forgery'] })
    expect(diagnoseLog(log)!.title).toMatch(/данных мода или датапака/)
  })
  it('understands the Fabric "Incompatible mods found" block', () => {
    const log = `[main/ERROR]: Incompatible mods found!
	 - Mod 'Archers (RPG Series)' (archers) 3.1.3+1.21.1 requires any version of structure_pool_api, which is missing!
	 - Mod 'Wizards (RPG Series)' (wizards) 3.1.3+1.21.1 requires any version of structure_pool_api, which is missing!
	 - Mod 'Adorable Hamster Pets' (adorablehamsterpets) 3.7.0 requires version 0.7.6 or later of fzzy_config, which is missing!`
    const d = diagnoseLog(log)!
    expect(d.hint).toBe('mods')
    expect(d.issues.map((i) => i.modId)).toEqual(['structure_pool_api', 'fzzy_config'])
    expect(d.issues[0].requiredBy).toEqual(['Archers (RPG Series)', 'Wizards (RPG Series)'])
  })
  it('understands Forge missing dependencies', () => {
    const d = diagnoseLog(`Missing or unsupported mandatory dependencies:
		Mod ID: 'flywheel', Requested by: 'create', Expected range: '[1.0,)', Actual version: '[MISSING]'`)!
    expect(d.issues[0]).toMatchObject({ kind: 'missing', modId: 'flywheel', requiredBy: ['create'] })
  })
  it('memory, port, eula and suspects', () => {
    expect(diagnoseLog('Exception in thread "main" java.lang.OutOfMemoryError: Java heap space')!.hint).toBe('memory')
    expect(diagnoseLog('**** FAILED TO BIND TO PORT!')!.hint).toBe('port')
    expect(diagnoseLog('You need to agree to the EULA in order to run the server.')!.hint).toBe('eula')
    const d = diagnoseLog('boom', { name: 'crash-2026.txt', text: 'Description: Ticking entity\nSuspected Mods: Naturalist (naturalist)\n' })!
    expect(d).toMatchObject({ hint: 'unknown', suspects: ['Naturalist (naturalist)'], crashReport: 'crash-2026.txt' })
    expect(diagnoseLog('[Server thread/INFO]: Stopping server')).toBeNull()
  })
  it('maps mod ids to Modrinth projects', () => {
    expect(projectCandidates('fabric-networking-api-v1')).toEqual(['fabric-api'])
    expect(projectCandidates('structure_pool_api')[0]).toBe('structure-pool-api')
    expect(projectCandidates('owo')[0]).toBe('owo-lib')
  })
})

// Real jars + Modrinth: CC_REAL_PACK=<server dir with the DuoSoul pack>
const PACK = process.env.CC_REAL_PACK
describe.runIf(!!PACK && existsSync(PACK ?? ''))('doctor on a real modpack (network)', () => {
  it('reports the missing Structure Pool API and downloads it from Modrinth', async () => {
    const { ModFixer } = await import('../src/main/core/ModFixer')
    const { ModManager } = await import('../src/main/core/ModManager')
    const { configureEnv } = await import('../src/main/core/env')
    const { rm } = await import('node:fs/promises')
    configureEnv({ trash: (p) => rm(p, { force: true }) })
    const dir = mkdtempSync(join(tmpdir(), 'doctor-'))
    cpSync(join(PACK!, 'mods'), join(dir, 'mods'), { recursive: true })
    for (const f of readdirSync(join(dir, 'mods'))) if (/structure.?pool/i.test(f)) rmSync(join(dir, 'mods', f))
    const fixer = new ModFixer(new ModManager())
    const ref = { dir, type: 'fabric' as const, version: '1.21.1', isRunning: () => false }
    const before = await fixer.report(ref)
    expect(before.issues.map((i) => i.modId)).toEqual(['structure_pool_api'])
    const res = await fixer.fix(ref)
    expect(res.failed).toEqual([])
    expect(res.fixed.some((f) => /structure/i.test(f))).toBe(true)
    expect((await fixer.report(ref)).issues).toEqual([])
  }, 120_000)
})
