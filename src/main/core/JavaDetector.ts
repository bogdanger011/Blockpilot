// Finds installed Java runtimes (JAVA_HOME, PATH, common vendor folders, Minecraft launcher runtimes).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, delimiter } from 'node:path'
import type { JavaInstall } from '@shared/types'

const isWin = process.platform === 'win32'
const JAVA_BIN = isWin ? 'java.exe' : 'java'

function vendorOf(text: string): string | undefined {
  const map: [RegExp, string][] = [
    [/Temurin|Adoptium|AdoptOpenJDK/i, 'Eclipse Temurin'],
    [/Zulu/i, 'Azul Zulu'],
    [/Microsoft/i, 'Microsoft'],
    [/Corretto/i, 'Amazon Corretto'],
    [/GraalVM/i, 'GraalVM'],
    [/Liberica|BellSoft/i, 'Liberica'],
    [/Semeru|OpenJ9/i, 'IBM Semeru'],
    [/Java\(TM\)|HotSpot\(TM\)/i, 'Oracle'],
    [/OpenJDK/i, 'OpenJDK']
  ]
  return map.find(([re]) => re.test(text))?.[1]
}

export function parseJavaVersionOutput(out: string): { version: string; major: number; vendor?: string } | null {
  const m = /version "([^"]+)"/.exec(out)
  if (!m) return null
  const version = m[1]
  const parts = version.split(/[._-]/).map(Number)
  const major = parts[0] === 1 ? parts[1] : parts[0]
  if (!Number.isFinite(major)) return null
  return { version, major, vendor: vendorOf(out) }
}

export function probeJava(javaPath: string): Promise<JavaInstall | null> {
  return new Promise((resolve) => {
    execFile(javaPath, ['-version'], { timeout: 10000, windowsHide: true }, (err, stdout, stderr) => {
      const out = `${stderr}\n${stdout}`
      const parsed = parseJavaVersionOutput(out)
      if (!parsed) return resolve(err ? null : null)
      resolve({ path: javaPath, ...parsed })
    })
  })
}

/** Oracle's installer puts a small java.exe into PATH that starts the real one as a child process. */
export function isJavaShim(javaPath: string): boolean {
  return /[\\/]Oracle[\\/]Java[\\/]java(?:8)?path(?:_target_\d+)?[\\/]java\.exe$/i.test(javaPath)
}

export function parseJavaHome(out: string): string | null {
  return /^\s*java\.home = (.+?)\s*$/m.exec(out)?.[1] ?? null
}

const realPaths = new Map<string, Promise<string>>()

/**
 * The java.exe behind Oracle's shim. A server started through the shim shows the shim's memory (10 MB)
 * and CPU instead of its own, and silently moves to another Java when Oracle's updater runs.
 */
export function realJava(javaPath: string): Promise<string> {
  // a bare "java" on Windows is usually that shim too: it comes first in PATH
  if (!isJavaShim(javaPath) && !(isWin && /^java(?:\.exe)?$/i.test(javaPath))) return Promise.resolve(javaPath)
  const known = realPaths.get(javaPath)
  if (known) return known
  const found = new Promise<string>((resolve) => {
    execFile(javaPath, ['-XshowSettings:properties', '-version'], { timeout: 10000, windowsHide: true }, (_err, stdout, stderr) => {
      const home = parseJavaHome(`${stderr}\n${stdout}`)
      const real = home ? join(home, 'bin', JAVA_BIN) : ''
      resolve(real && existsSync(real) ? real : javaPath)
    })
  })
  realPaths.set(javaPath, found)
  // the updater may point the shim elsewhere later
  void found.then(() => setTimeout(() => realPaths.delete(javaPath), 60_000).unref?.())
  return found
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => join(dir, e.name))
  } catch {
    return []
  }
}

/** Minecraft launcher runtimes: runtime/<component>/<platform>/<component>/bin/java */
async function launcherRuntimes(root: string): Promise<string[]> {
  const out: string[] = []
  for (const comp of await subdirs(root)) {
    for (const plat of await subdirs(comp)) {
      for (const inner of await subdirs(plat)) {
        out.push(join(inner, 'bin', JAVA_BIN))
        out.push(join(inner, 'jre.bundle', 'Contents', 'Home', 'bin', JAVA_BIN))
      }
    }
  }
  return out
}

async function candidatePaths(): Promise<string[]> {
  const home = homedir()
  const c: string[] = []
  if (process.env.JAVA_HOME) c.push(join(process.env.JAVA_HOME, 'bin', JAVA_BIN))
  for (const p of (process.env.PATH ?? '').split(delimiter)) if (p) c.push(join(p, JAVA_BIN))

  const vendorRoots: string[] = []
  if (isWin) {
    const pf = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['ProgramW6432']].filter(
      Boolean
    ) as string[]
    for (const base of pf) {
      for (const v of [
        'Java',
        'Eclipse Adoptium',
        'Eclipse Foundation',
        'AdoptOpenJDK',
        'Microsoft',
        'Zulu',
        'Amazon Corretto',
        'BellSoft',
        'Semeru',
        'GraalVM',
        'OpenJDK'
      ])
        vendorRoots.push(join(base, v))
      c.push(...(await launcherRuntimes(join(base, 'Minecraft Launcher', 'runtime'))))
    }
    if (process.env.APPDATA) c.push(...(await launcherRuntimes(join(process.env.APPDATA, '.minecraft', 'runtime'))))
    if (process.env.LOCALAPPDATA) {
      c.push(
        ...(await launcherRuntimes(
          join(process.env.LOCALAPPDATA, 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Local', 'runtime')
        ))
      )
    }
  } else if (process.platform === 'darwin') {
    for (const root of ['/Library/Java/JavaVirtualMachines', join(home, 'Library/Java/JavaVirtualMachines')]) {
      for (const d of await subdirs(root)) c.push(join(d, 'Contents', 'Home', 'bin', 'java'))
    }
    for (const root of ['/opt/homebrew/opt', '/usr/local/opt']) {
      for (const d of await subdirs(root)) if (/openjdk/.test(d)) c.push(join(d, 'bin', 'java'))
    }
    c.push(...(await launcherRuntimes(join(home, 'Library/Application Support/minecraft/runtime'))))
  } else {
    vendorRoots.push('/usr/lib/jvm', '/usr/java', '/opt/java', '/opt/jdk', join(home, '.jdks'))
    vendorRoots.push(join(home, '.sdkman/candidates/java'))
    c.push(...(await launcherRuntimes(join(home, '.minecraft/runtime'))))
  }
  for (const root of vendorRoots) {
    for (const d of await subdirs(root)) {
      c.push(join(d, 'bin', JAVA_BIN))
      c.push(join(d, 'Contents', 'Home', 'bin', JAVA_BIN))
    }
  }
  return c
}

export async function detectJavaInstalls(extraBinaries: string[] = []): Promise<JavaInstall[]> {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const p of [...extraBinaries, ...(await candidatePaths())]) {
    if (!existsSync(p)) continue
    let real = p
    try {
      real = await realpath(p)
    } catch {
      /* keep p */
    }
    if (seen.has(real)) continue
    seen.add(real)
    unique.push(p)
  }
  const real = [...new Map((await Promise.all(unique.map(realJava))).map((p) => [isWin ? p.toLowerCase() : p, p])).values()]
  const probed = await Promise.all(real.map((p) => probeJava(p)))
  const result = probed.filter((x): x is JavaInstall => x !== null)
  result.sort((a, b) => b.major - a.major)
  return result
}
