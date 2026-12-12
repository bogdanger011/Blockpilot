// Archive extraction under attack: paths, symlinks, duplicates, zip bombs, lying headers, broken files, aborts.
import { describe, expect, it } from 'vitest'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yazl from 'yazl'
import { UnsafeArchiveError, extractZipSafe } from '../src/main/core/safeZip'

type Item = { name: string; data?: Buffer | string; mode?: number; store?: boolean }
function makeZip(items: Item[]): Promise<string> {
  const out = join(mkdtempSync(join(tmpdir(), 'bp-zip-')), 'a.zip')
  const z = new yazl.ZipFile()
  for (const i of items) {
    if (i.name.endsWith('/')) z.addEmptyDirectory(i.name)
    else z.addBuffer(Buffer.isBuffer(i.data) ? i.data : Buffer.from(i.data ?? 'x'), i.name, { mode: i.mode, compress: !i.store })
  }
  z.end()
  return new Promise((res) => z.outputStream.pipe(createWriteStream(out)).on('close', () => res(out)))
}
const dest = () => join(mkdtempSync(join(tmpdir(), 'bp-out-')), 'dest')
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : [])

describe('extractZipSafe', () => {
  it('extracts a normal archive with folders', async () => {
    const zip = await makeZip([{ name: 'world/' }, { name: 'world/level.dat', data: 'LVL' }, { name: 'mods/a.jar', data: 'JAR' }])
    const d = dest()
    expect(await extractZipSafe(zip, d)).toBe(2)
    expect(readFileSync(join(d, 'world', 'level.dat'), 'utf8')).toBe('LVL')
    expect(readFileSync(join(d, 'mods', 'a.jar'), 'utf8')).toBe('JAR')
  })

  it('refuses an archive with too many entries before writing anything', async () => {
    const zip = await makeZip(Array.from({ length: 300 }, (_, i) => ({ name: `f/${i}.txt` })))
    const d = dest()
    await expect(extractZipSafe(zip, d, undefined, { limits: { maxEntries: 100 } })).rejects.toThrow(/слишком много файлов/)
    expect(existsSync(d)).toBe(false)
  })

  it('refuses a file over the size limit and an archive over the total limit', async () => {
    const big = await makeZip([{ name: 'big.bin', data: Buffer.alloc(300_000, 7) }])
    await expect(extractZipSafe(big, dest(), undefined, { limits: { maxFileBytes: 100_000 } })).rejects.toThrow(/слишком большой/)
    const many = await makeZip(Array.from({ length: 5 }, (_, i) => ({ name: `p${i}.bin`, data: Buffer.alloc(50_000, i) })))
    const d = dest()
    await expect(extractZipSafe(many, d, undefined, { limits: { maxTotalBytes: 120_000 } })).rejects.toThrow(/больше чем в/)
    expect(files(d)).toEqual([]) // the files written before the limit hit are removed again
  })

  it('stops a zip bomb by its compression ratio while it is being written', async () => {
    const bomb = await makeZip([{ name: 'zeros.bin', data: Buffer.alloc(20 * 1024 * 1024) }])
    const d = dest()
    await expect(extractZipSafe(bomb, d, undefined, { limits: { ratioFloorBytes: 1024 * 1024, maxRatio: 50 } })).rejects.toThrow(/zip-бомба/)
    expect(files(d)).toEqual([])
    // the same data is fine when the ratio limit allows it (defaults: ratio is ignored below 64 MB per file)
    expect(await extractZipSafe(bomb, dest())).toBe(1)
  })

  it('catches entries whose real data is bigger than the header says', async () => {
    const zip = await makeZip([{ name: 'ok.txt', data: 'fine' }, { name: 'liar.bin', data: Buffer.alloc(200_000, 1) }])
    const buf = readFileSync(zip)
    // rewrite the declared uncompressed size of liar.bin (local header + central directory) to 10 bytes
    for (const sig of [0x04034b50, 0x02014b50]) {
      for (let i = buf.indexOf(Buffer.from('liar.bin')); i > 0; i--) {
        if (buf.readUInt32LE(i) !== sig) continue
        buf.writeUInt32LE(10, i + (sig === 0x04034b50 ? 22 : 24))
        break
      }
      const cd = buf.lastIndexOf(Buffer.from('liar.bin'))
      for (let i = cd; i > 0; i--)
        if (buf.readUInt32LE(i) === 0x02014b50) {
          buf.writeUInt32LE(10, i + 24)
          break
        }
    }
    writeFileSync(zip, buf)
    const d = dest()
    await expect(extractZipSafe(zip, d)).rejects.toThrow(UnsafeArchiveError)
    expect(files(d)).toEqual([])
  })

  it('reports damaged and truncated archives and cleans up', async () => {
    const notZip = join(mkdtempSync(join(tmpdir(), 'bp-bad-')), 'x.zip')
    writeFileSync(notZip, 'this is not a zip file at all')
    await expect(extractZipSafe(notZip, dest())).rejects.toThrow(/повреждён|не ZIP/)
    const zip = await makeZip([{ name: 'a.txt', data: 'A'.repeat(5000) }, { name: 'b.txt', data: 'B'.repeat(5000) }])
    const buf = readFileSync(zip)
    writeFileSync(zip, buf.subarray(0, buf.length - 30)) // central directory cut off
    await expect(extractZipSafe(zip, dest())).rejects.toThrow(UnsafeArchiveError)
    // corrupt the compressed data of the second file: the first is written, then removed
    const ok = await makeZip([{ name: 'a.txt', data: 'A'.repeat(5000) }, { name: 'b.txt', data: Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7919) % 251)) }])
    const b2 = readFileSync(ok)
    const at = b2.indexOf(Buffer.from('b.txt')) + 'b.txt'.length + 40
    for (let i = at; i < at + 200; i++) b2[i] ^= 0xff
    writeFileSync(ok, b2)
    const d = dest()
    await expect(extractZipSafe(ok, d)).rejects.toThrow()
    expect(files(d)).toEqual([])
  })

  it('stops when aborted and removes what it wrote', async () => {
    const zip = await makeZip(Array.from({ length: 40 }, (_, i) => ({ name: `f${i}.bin`, data: Buffer.alloc(100_000, i) })))
    const d = dest()
    const ctrl = new AbortController()
    const p = extractZipSafe(zip, d, (n) => {
      if (n === 'f5.bin') ctrl.abort()
      return n
    }, { signal: ctrl.signal })
    await expect(p).rejects.toThrow(/отменена/)
    expect(files(d)).toEqual([])
  })

  it('keeps files outside the destination untouched', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'bp-par-'))
    const d = join(parent, 'dest')
    writeFileSync(join(parent, 'victim.txt'), 'safe')
    // the names are injected through the mapper: yazl refuses to write such entries itself
    const zip = await makeZip([{ name: 'ok.txt' }])
    for (const name of ['../victim.txt', '..\\victim.txt', '/etc/evil', 'C:/evil.txt', 'a/../../victim.txt']) {
      await expect(extractZipSafe(zip, d, () => name)).rejects.toThrow(UnsafeArchiveError)
    }
    expect(readFileSync(join(parent, 'victim.txt'), 'utf8')).toBe('safe')
  })

  it('refuses symlink entries and symlinked folders already in the destination', async () => {
    const link = await makeZip([{ name: 'evil', data: '/etc/passwd', mode: 0o120777 }])
    await expect(extractZipSafe(link, dest())).rejects.toThrow(/Символические ссылки/)

    const outside = mkdtempSync(join(tmpdir(), 'bp-outside-'))
    const d = dest()
    mkdirSync(d, { recursive: true })
    symlinkSync(outside, join(d, 'mods'), 'junction')
    await expect(extractZipSafe(await makeZip([{ name: 'mods/a.jar', data: 'JAR' }]), d)).rejects.toThrow(/символическую ссылку/)
    expect(readdirSync(outside)).toEqual([])
  })

  it('refuses the same file twice', async () => {
    const z = new yazl.ZipFile()
    z.addBuffer(Buffer.from('one'), 'config/a.toml')
    z.addBuffer(Buffer.from('two'), 'config/a.toml')
    z.end()
    const out = join(mkdtempSync(join(tmpdir(), 'bp-dup-')), 'dup.zip')
    await new Promise((r) => z.outputStream.pipe(createWriteStream(out)).on('close', () => r(undefined)))
    const d = dest()
    await expect(extractZipSafe(out, d)).rejects.toThrow(/дважды/)
    expect(files(d)).toEqual([])
    if (process.platform === 'win32' || process.platform === 'darwin') {
      await expect(extractZipSafe(await makeZip([{ name: 'A.txt' }, { name: 'a.txt' }]), dest())).rejects.toThrow(/дважды/)
    }
  })

  it('a mapped (modpack overrides) extraction keeps the checks', async () => {
    const zip = await makeZip([{ name: 'overrides/config/x.toml', data: 'x' }, { name: 'client-overrides/options.txt' }])
    const d = dest()
    expect(await extractZipSafe(zip, d, (n) => (n.startsWith('overrides/') ? n.slice(10) : null))).toBe(1)
    expect(files(d)).toEqual(['config', join('config', 'x.toml')])
  })
})
