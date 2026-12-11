// Safe ZIP writing (yazl) and extraction (yauzl).
// Extraction rejects absolute paths, drive letters, ".." segments and symlink entries, and re-checks that every
// target stays inside the destination — a crafted "backup" or Java archive cannot write outside its folder.
// (Replaces extract-zip, which has an unfixed symlink path-traversal vulnerability.)
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yauzl, { type Entry, type ZipFile as YauzlZip } from 'yauzl'
import yazl from 'yazl'
import { t } from '@shared/i18n'

export class UnsafeArchiveError extends Error {}

const S_IFMT = 0o170000
const S_IFLNK = 0o120000

/** True for a relative path without "..", drive letters, NUL or leading slashes. */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.includes('\0')) return false
  const n = name.replace(/\\/g, '/')
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n)) return false
  return !n.split('/').some((p) => p === '..')
}

function isSymlinkEntry(e: Entry): boolean {
  return ((e.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK
}

function openZip(path: string): Promise<YauzlZip> {
  return new Promise((res, rej) => yauzl.open(path, { lazyEntries: true, autoClose: true, decodeStrings: true }, (err, z) => (err || !z ? rej(err ?? new Error('zip')) : res(z))))
}

/**
 * Extracts `zipPath` into `destDir` (created if missing). `map` can rename entries or skip them (return null),
 * e.g. to take only "overrides/…" out of a modpack; the safety checks apply to the mapped name.
 */
export async function extractZipSafe(zipPath: string, destDir: string, map?: (name: string) => string | null): Promise<number> {
  let written = 0
  const root = resolve(destDir)
  await mkdir(root, { recursive: true })
  const zip = await openZip(zipPath)
  await new Promise<void>((resolveAll, reject) => {
    const fail = (err: Error) => {
      zip.close()
      // yauzl itself refuses "../x", "/abs" and "C:\\x" names — report them the same way
      if (/invalid relative path|absolute path|invalid characters/i.test(err.message)) reject(new UnsafeArchiveError(t("Небезопасный путь в архиве ({0})", err.message)))
      else reject(err)
    }
    zip.on('error', fail)
    zip.on('end', () => resolveAll())
    zip.on('entry', (entry: Entry) => {
      void (async () => {
        const raw = entry.fileName.replace(/\\/g, '/')
        const name = map ? map(raw) : raw
        if (name === null || name === '' || name === '/') {
          zip.readEntry()
          return
        }
        if (!isSafeEntryName(name)) throw new UnsafeArchiveError(t("Небезопасный путь в архиве: {0}", entry.fileName))
        if (isSymlinkEntry(entry)) throw new UnsafeArchiveError(t("Символические ссылки в архиве запрещены: {0}", entry.fileName))
        const target = resolve(root, name)
        if (target !== root && !target.startsWith(root + sep)) throw new UnsafeArchiveError(t("Путь вне папки назначения: {0}", entry.fileName))
        if (name.endsWith('/')) {
          await mkdir(target, { recursive: true })
          zip.readEntry()
          return
        }
        await mkdir(dirname(target), { recursive: true })
        const mode = (entry.externalFileAttributes >>> 16) & 0o777
        const stream = await new Promise<NodeJS.ReadableStream>((res, rej) => zip.openReadStream(entry, (e, s) => (e || !s ? rej(e ?? new Error('stream')) : res(s))))
        await pipeline(stream, createWriteStream(target, { mode: mode & 0o111 ? 0o755 : 0o644 }))
        written++
        zip.readEntry()
      })().catch(fail)
    })
    zip.readEntry()
  })
  return written
}

export interface ZipSource {
  /** Absolute path on disk. */
  abs: string
  /** Path inside the archive (forward slashes). */
  name: string
  size: number
  mtime: Date
}

/** Recursively lists regular files under `dir` (symlinks are skipped, never followed). */
export async function walkFiles(dir: string, prefix: string, skip: (rel: string) => boolean = () => false): Promise<ZipSource[]> {
  const out: ZipSource[] = []
  const walk = async (abs: string, rel: string) => {
    for (const e of await readdir(abs, { withFileTypes: true }).catch(() => [])) {
      const childAbs = join(abs, e.name)
      const childRel = rel ? `${rel}/${e.name}` : e.name
      if (skip(childRel)) continue
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) await walk(childAbs, childRel)
      else if (e.isFile()) {
        const st = await lstat(childAbs).catch(() => null)
        if (st?.isFile()) out.push({ abs: childAbs, name: childRel, size: st.size, mtime: st.mtime })
      }
    }
  }
  await walk(dir, prefix)
  return out
}

/** Writes a deflated ZIP. Files are opened one at a time; progress reports uncompressed bytes read. */
export async function createZip(outPath: string, files: ZipSource[], onProgress?: (bytes: number) => void): Promise<void> {
  const zip = new yazl.ZipFile()
  let done = 0
  const out = createWriteStream(outPath)
  const finished = pipeline(zip.outputStream, out)
  for (const f of files) {
    zip.addReadStreamLazy(f.name, { mtime: f.mtime, compress: true }, (cb) => {
      const rs = createReadStream(f.abs)
      rs.on('data', (c: Buffer | string) => {
        done += c.length
        onProgress?.(done)
      })
      cb(null, rs)
    })
  }
  zip.end()
  await finished
}

/** Relative path helper that always uses forward slashes. */
export function relPosix(from: string, to: string): string {
  return relative(from, to).split(sep).join('/')
}
