// Damaged mod settings: a crash or power cut while a mod writes its config leaves a file that is empty,
// literally `null`, cut off in the middle, or filled with zero bytes. Many mods then crash the whole server
// at start ("Cannot read field … because config is null"). Such files are found here and set aside (renamed,
// never deleted) so each mod writes its defaults again on the next start.
import { open, readdir, rename } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

const CONFIG_DIRS = ['config', 'defaultconfigs']
const TEXT_RE = /\.(json5?|toml|ya?ml|properties|cfg|conf|snbt)$/i
const MAX_FILES = 5000
const MAX_SIZE = 4 * 1024 * 1024

/** JSON with the comments and trailing commas many mods allow in their .json files. */
function parsesAsLenientJson(text: string): boolean {
  const stripped = text
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str: string | undefined) => str ?? '')
    .replace(/,(\s*[}\]])/g, '$1')
  try {
    JSON.parse(stripped)
    return true
  } catch {
    return false
  }
}

/** Why a config file looks damaged, or null when it looks fine. */
export function configProblem(name: string, buf: Buffer): string | null {
  if (buf.includes(0)) return 'zero-bytes'
  const text = buf.toString('utf8').replace(/^﻿/, '')
  const trimmed = text.trim()
  if (/\.json5?$/i.test(name)) {
    if (!trimmed) return 'empty'
    if (trimmed === 'null') return 'null'
    if (!parsesAsLenientJson(text)) return 'invalid'
  }
  return null
}

/** Damaged config files of a server, as paths relative to its folder. */
export async function findBrokenConfigs(serverDir: string): Promise<{ file: string; problem: string }[]> {
  const out: { file: string; problem: string }[] = []
  let seen = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || seen > MAX_FILES) return
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full, depth + 1)
      else if (e.isFile() && TEXT_RE.test(e.name)) {
        if (++seen > MAX_FILES) return
        // size and contents from one open file: no check-then-read window
        const handle = await open(full, 'r').catch(() => null)
        if (!handle) continue
        let buf: Buffer | null = null
        try {
          if ((await handle.stat()).size <= MAX_SIZE) buf = await handle.readFile()
        } finally {
          await handle.close()
        }
        if (!buf) continue
        const problem = configProblem(e.name, buf)
        if (problem) out.push({ file: relative(serverDir, full).split(sep).join('/'), problem })
      }
    }
  }
  for (const d of CONFIG_DIRS) await walk(join(serverDir, d), 0)
  return out
}

/** Renames damaged configs to <name>.broken-<time> (inside the config folders only). Returns the new names. */
export async function setAsideConfigs(serverDir: string, files: string[]): Promise<string[]> {
  const root = resolve(serverDir)
  const allowed = CONFIG_DIRS.map((d) => join(root, d) + sep)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const done: string[] = []
  for (const f of files) {
    const full = resolve(root, f)
    if (!allowed.some((a) => full.startsWith(a))) continue
    await rename(full, `${full}.broken-${stamp}`)
    done.push(`${f}.broken-${stamp}`)
  }
  return done
}
