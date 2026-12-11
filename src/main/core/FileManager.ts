// Sandboxed file browser for a server folder (all paths are validated to stay inside the root).
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, open, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { FileContent, FileEntry } from '@shared/types'
import { env } from './env'
import { t } from '@shared/i18n'

const MAX_TEXT = 4 * 1024 * 1024

const EXECUTABLE_EXT = /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|pif|lnk|hta|cpl|jar|sh|command|app|reg|url)$/i

/** Files that would run code if opened with the OS default handler. */
export function isExecutableFile(path: string): boolean {
  return EXECUTABLE_EXT.test(path)
}

export function safeResolve(root: string, rel: string): string {
  const base = resolve(root)
  const full = resolve(base, rel.replace(/^[/\\]+/, ''))
  if (full !== base && !full.startsWith(base + sep)) throw new Error(t("Путь вне папки сервера"))
  return full
}

function toRel(root: string, full: string): string {
  return relative(resolve(root), full).split(sep).join('/')
}

/**
 * safeResolve + symlink check: the real path (or the real path of the nearest existing parent)
 * must stay inside the real server folder, so a symlink inside the server cannot lead outside.
 */
export async function safeResolveReal(root: string, rel: string): Promise<string> {
  const full = safeResolve(root, rel)
  const realRoot = await realpath(resolve(root))
  let probe = full
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
  const real = await realpath(probe)
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error(t("Путь ведёт за пределы папки сервера (символическая ссылка)"))
  return full
}

export class FileManager {
  resolveReal(root: string, rel: string): Promise<string> {
    return safeResolveReal(root, rel)
  }

  async list(root: string, rel: string): Promise<FileEntry[]> {
    const dir = await safeResolveReal(root, rel)
    const entries = await readdir(dir, { withFileTypes: true })
    const out: FileEntry[] = []
    for (const e of entries) {
      const full = join(dir, e.name)
      try {
        const st = await stat(full)
        out.push({
          name: e.name,
          path: toRel(root, full),
          isDirectory: st.isDirectory(),
          size: st.isDirectory() ? 0 : st.size,
          modifiedAt: st.mtimeMs
        })
      } catch {
        /* broken symlink etc. */
      }
    }
    return out.sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1))
  }

  async read(root: string, rel: string): Promise<FileContent> {
    const full = await safeResolveReal(root, rel)
    const st = await stat(full)
    if (st.isDirectory()) throw new Error(t("Это папка"))
    const res: FileContent = { path: toRel(root, full), size: st.size, binary: false, tooLarge: false, content: '' }
    if (st.size > MAX_TEXT) return { ...res, tooLarge: true }
    const fh = await open(full, 'r')
    try {
      const probe = Buffer.alloc(Math.min(8192, st.size))
      await fh.read(probe, 0, probe.length, 0)
      if (probe.includes(0)) return { ...res, binary: true }
    } finally {
      await fh.close()
    }
    return { ...res, content: await readFile(full, 'utf8') }
  }

  async write(root: string, rel: string, content: string): Promise<void> {
    await writeFile(await safeResolveReal(root, rel), content, 'utf8')
  }

  async mkdir(root: string, rel: string): Promise<void> {
    await mkdir(await safeResolveReal(root, rel), { recursive: true })
  }

  async createFile(root: string, rel: string): Promise<void> {
    const full = await safeResolveReal(root, rel)
    if (existsSync(full)) throw new Error(t("Файл уже существует"))
    await writeFile(full, '', 'utf8')
  }

  async remove(root: string, rel: string): Promise<void> {
    const full = await safeResolveReal(root, rel)
    if (full === resolve(root)) throw new Error(t("Нельзя удалить корневую папку сервера"))
    await env.trash(full)
  }

  async rename(root: string, rel: string, newName: string): Promise<string> {
    if (!newName || /[/\\]/.test(newName) || newName === '.' || newName === '..') throw new Error(t("Недопустимое имя"))
    const full = await safeResolveReal(root, rel)
    const target = await safeResolveReal(root, join(dirname(toRel(root, full)), newName))
    if (existsSync(target)) throw new Error(t("Файл с таким именем уже существует"))
    await rename(full, target)
    return toRel(root, target)
  }

  /** Copies external files/folders (drag & drop) into a folder of the server. */
  async importFiles(root: string, relDir: string, paths: string[]): Promise<number> {
    const dir = await safeResolveReal(root, relDir)
    let n = 0
    for (const p of paths) {
      const target = safeResolve(root, join(toRel(root, dir), basename(p)))
      const st = await stat(p)
      if (st.isDirectory()) await cp(p, target, { recursive: true })
      else await copyFile(p, target)
      n++
    }
    return n
  }
}
