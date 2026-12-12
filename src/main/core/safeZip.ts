// Safe ZIP writing (yazl) and extraction (yauzl).
// Extraction rejects absolute paths, drive letters, ".." segments and symlink entries, and re-checks that every
// target stays inside the destination — a crafted "backup" or Java archive cannot write outside its folder.
// It also caps what an archive may cost (entries, bytes per file and in total, compression ratio), counting
// the bytes actually written rather than trusting the sizes the archive declares, and removes what it wrote
// when it fails. (Replaces extract-zip, which has an unfixed symlink path-traversal vulnerability.)
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { lstat, mkdir, readdir, realpath, rm, rmdir } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yauzl, { type Entry, type ZipFile as YauzlZip } from 'yauzl'
import yazl from 'yazl'
import { t } from '@shared/i18n'

export class UnsafeArchiveError extends Error {}

const S_IFMT = 0o170000
const S_IFLNK = 0o120000
const GiB = 1024 ** 3
const MiB = 1024 ** 2

export interface ExtractLimits {
  /** Entries in the archive (files + folders). */
  maxEntries: number
  /** Uncompressed bytes of one file. */
  maxFileBytes: number
  /** Uncompressed bytes of the whole extraction. */
  maxTotalBytes: number
  /**
   * Uncompressed / compressed. Checked per file once it is past `ratioFloorBytes` and for the whole archive:
   * small text files compress a lot and are fine, gigabytes out of a few megabytes are a zip bomb.
   */
  maxRatio: number
  ratioFloorBytes: number
}

/** Fits big worlds and modpacks (region files compress ~1–3×, jars are already compressed). */
export const DEFAULT_EXTRACT_LIMITS: ExtractLimits = {
  maxEntries: 250_000,
  maxFileBytes: 8 * GiB,
  maxTotalBytes: 64 * GiB,
  maxRatio: 100,
  ratioFloorBytes: 64 * MiB
}

export interface ExtractOptions {
  limits?: Partial<ExtractLimits>
  signal?: AbortSignal
}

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
  // validateEntrySizes (yauzl default) also fails an entry whose data does not match its declared size
  return new Promise((res, rej) =>
    yauzl.open(path, { lazyEntries: true, autoClose: true, decodeStrings: true, validateEntrySizes: true }, (err, z) => (err || !z ? rej(err ?? new Error('zip')) : res(z)))
  )
}

/** Names that are the same file on this OS (Windows and macOS compare case-insensitively). */
const fileKey = (target: string) => (process.platform === 'win32' || process.platform === 'darwin' ? target.toLowerCase() : target)

const mb = (n: number) => `${Math.round(n / MiB)} MB`

/**
 * Extracts `zipPath` into `destDir` (created if missing). `map` can rename entries or skip them (return null),
 * e.g. to take only "overrides/…" out of a modpack; the safety checks apply to the mapped name.
 * On any error the files and folders this call created are removed again (files it overwrote stay overwritten).
 */
export async function extractZipSafe(zipPath: string, destDir: string, map?: (name: string) => string | null, opts: ExtractOptions = {}): Promise<number> {
  const lim = { ...DEFAULT_EXTRACT_LIMITS, ...opts.limits }
  let written = 0
  let entries = 0
  let total = 0
  let compressed = 0
  const root = resolve(destDir)
  const createdDirs: string[] = []
  const ensureDir = async (dir: string) => {
    const missing: string[] = []
    for (let d = dir; d !== root && d.startsWith(root + sep) && !existsSync(d); d = dirname(d)) missing.push(d)
    await mkdir(dir, { recursive: true })
    createdDirs.push(...missing.reverse())
  }
  if (!existsSync(root)) createdDirs.push(root)
  await mkdir(root, { recursive: true })
  const realRoot = await realpath(root)
  const createdFiles: string[] = []
  const seen = new Set<string>()
  /** A folder already in the destination may be a symlink pointing elsewhere: never write through it. */
  const realDirs = new Map<string, boolean>()
  const insideReally = async (dir: string) => {
    let ok = realDirs.get(dir)
    if (ok === undefined) {
      const real = await realpath(dir)
      ok = real === realRoot || real.startsWith(realRoot + sep)
      realDirs.set(dir, ok)
    }
    return ok
  }

  const cleanup = async () => {
    for (const f of createdFiles.reverse()) await rm(f, { force: true }).catch(() => undefined)
    for (const d of createdDirs.reverse()) await rmdir(d).catch(() => undefined)
  }

  /** The file being written: an abort or an error waits for it before cleaning up. */
  let active: { stream: NodeJS.ReadableStream; done: Promise<unknown> } | null = null
  let zip: YauzlZip
  try {
    zip = await openZip(zipPath)
  } catch (err) {
    await cleanup()
    throw new UnsafeArchiveError(t("Архив повреждён или это не ZIP: {0}", (err as Error).message))
  }
  try {
    await new Promise<void>((resolveAll, reject) => {
      let failed = false
      const fail = (err: Error) => {
        if (failed) return
        failed = true
        ;(active?.stream as { destroy?: (e?: Error) => void } | undefined)?.destroy?.(err)
        zip.close()
        // yauzl itself refuses "../x", "/abs" and "C:\\x" names — report them the same way
        if (/invalid relative path|absolute path|invalid characters/i.test(err.message)) reject(new UnsafeArchiveError(t("Небезопасный путь в архиве ({0})", err.message)))
        else if (err instanceof UnsafeArchiveError || err.name === 'AbortError') reject(err)
        else reject(new UnsafeArchiveError(t("Архив повреждён: {0}", err.message)))
      }
      if (opts.signal?.aborted) return fail(Object.assign(new Error(t("Распаковка отменена")), { name: 'AbortError' }))
      opts.signal?.addEventListener('abort', () => fail(Object.assign(new Error(t("Распаковка отменена")), { name: 'AbortError' })), { once: true })
      if (zip.entryCount > lim.maxEntries) return fail(new UnsafeArchiveError(t("В архиве слишком много файлов: {0} (можно до {1})", zip.entryCount, lim.maxEntries)))
      zip.on('error', fail)
      zip.on('end', () => resolveAll())
      zip.on('entry', (entry: Entry) => {
        void (async () => {
          if (failed) return
          if (++entries > lim.maxEntries) throw new UnsafeArchiveError(t("В архиве слишком много файлов: больше {0}", lim.maxEntries))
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
            await ensureDir(target)
            zip.readEntry()
            return
          }
          const key = fileKey(target)
          if (seen.has(key)) throw new UnsafeArchiveError(t("Файл встречается в архиве дважды: {0}", entry.fileName))
          seen.add(key)
          // the declared sizes give a fast "no" before anything is written; the real bytes are counted below
          if (entry.uncompressedSize > lim.maxFileBytes) throw new UnsafeArchiveError(t("Файл в архиве слишком большой: {0} ({1})", entry.fileName, mb(entry.uncompressedSize)))
          if (total + entry.uncompressedSize > lim.maxTotalBytes) throw new UnsafeArchiveError(t("Архив распаковывается больше чем в {0}", mb(lim.maxTotalBytes)))
          await ensureDir(dirname(target))
          if (!(await insideReally(dirname(target)))) throw new UnsafeArchiveError(t("Путь вне папки назначения (через символическую ссылку): {0}", entry.fileName))
          if ((await lstat(target).catch(() => null))?.isSymbolicLink()) throw new UnsafeArchiveError(t("Путь вне папки назначения (через символическую ссылку): {0}", entry.fileName))
          const existed = existsSync(target)
          const mode = (entry.externalFileAttributes >>> 16) & 0o777
          const stream = await new Promise<NodeJS.ReadableStream>((res, rej) => zip.openReadStream(entry, (e, s) => (e || !s ? rej(e ?? new Error('stream')) : res(s))))
          let fileBytes = 0
          const counter = new Transform({
            transform(chunk: Buffer, _enc, cb) {
              fileBytes += chunk.length
              total += chunk.length
              if (fileBytes > lim.maxFileBytes || fileBytes > entry.uncompressedSize) return cb(new UnsafeArchiveError(t("Файл в архиве больше, чем заявлено: {0}", entry.fileName)))
              if (total > lim.maxTotalBytes) return cb(new UnsafeArchiveError(t("Архив распаковывается больше чем в {0}", mb(lim.maxTotalBytes))))
              if (fileBytes > lim.ratioFloorBytes && fileBytes / Math.max(1, entry.compressedSize) > lim.maxRatio)
                return cb(new UnsafeArchiveError(t("Подозрительно сильное сжатие (zip-бомба?): {0}", entry.fileName)))
              cb(null, chunk)
            }
          })
          if (!existed) createdFiles.push(target)
          const done = pipeline(stream, counter, createWriteStream(target, { mode: mode & 0o111 ? 0o755 : 0o644 }))
          active = { stream, done }
          await done
          active = null
          compressed += entry.compressedSize
          if (total > lim.ratioFloorBytes * 4 && total / Math.max(1, compressed) > lim.maxRatio) throw new UnsafeArchiveError(t("Подозрительно сильное сжатие архива (zip-бомба?)"))
          written++
          zip.readEntry()
        })().catch(fail)
      })
      zip.readEntry()
    })
  } catch (err) {
    await (active as { done: Promise<unknown> } | null)?.done.catch(() => undefined)
    await cleanup()
    throw err
  }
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
