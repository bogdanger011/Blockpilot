// Small promise helpers around yauzl for reading entries from .jar/.zip files.
import yauzl, { type Entry, type ZipFile } from 'yauzl'
import { t } from '@shared/i18n'

export interface ZipReader {
  entries: Map<string, Entry>
  read(name: string, maxBytes?: number): Promise<Buffer | null>
  close(): void
}

export function openZip(path: string): Promise<ZipReader> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zip?: ZipFile) => wrap(err, zip, resolve, reject))
  })
}

/** Same as openZip for an archive held in memory (jars nested in jars). */
export function openZipBuffer(buf: Buffer): Promise<ZipReader> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip?: ZipFile) => wrap(err, zip, resolve, reject))
  })
}

/** Jars of big mods have tens of thousands of entries; millions only come from a crafted archive. */
const MAX_ENTRIES = 250_000

function wrap(err: Error | null, zip: ZipFile | undefined, resolve: (z: ZipReader) => void, reject: (e: Error) => void): void {
  // errors with a code come from the disk; the rest is yauzl's "End of central directory record signature not found"
  if (err && !(err as NodeJS.ErrnoException).code) return reject(new Error(t("Файл повреждён или это не ZIP-архив")))
  if (err || !zip) return reject(err ?? new Error(t("Не удалось открыть архив")))
  if (zip.entryCount > MAX_ENTRIES) {
    zip.close()
    return reject(new Error(t("В архиве слишком много файлов: {0} (можно до {1})", zip.entryCount, MAX_ENTRIES)))
  }
  const entries = new Map<string, Entry>()
  zip.on('entry', (e: Entry) => {
    entries.set(e.fileName, e)
    zip.readEntry()
  })
  zip.on('error', reject)
  zip.on('end', () => {
    resolve({
      entries,
      close: () => zip.close(),
      read: (name, maxBytes = 4 * 1024 * 1024) =>
        new Promise((res, rej) => {
          const entry = entries.get(name)
          if (!entry) return res(null)
          if (entry.uncompressedSize > maxBytes) return res(null)
          zip.openReadStream(entry, (e2, stream) => {
            if (e2 || !stream) return rej(e2 ?? new Error('stream'))
            const chunks: Buffer[] = []
            let size = 0
            stream.on('data', (c: Buffer) => {
              size += c.length
              // the declared size was checked above; this guards against data longer than declared
              if (size > maxBytes) return void (stream as unknown as { destroy(e: Error): void }).destroy(new Error(t("Файл в архиве больше, чем заявлено: {0}", name)))
              chunks.push(c)
            })
            stream.on('end', () => res(Buffer.concat(chunks)))
            stream.on('error', rej)
          })
        })
    })
  })
  zip.readEntry()
}

/** Top-level folder/file names inside an archive. */
export async function listTopLevel(path: string): Promise<string[]> {
  const z = await openZip(path)
  try {
    const set = new Set<string>()
    for (const name of z.entries.keys()) {
      const top = name.split('/')[0]
      if (top) set.add(top)
    }
    return [...set]
  } finally {
    z.close()
  }
}
