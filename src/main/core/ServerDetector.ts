// Auto-detects server type / version / launch jar in an existing server folder.
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { FolderInspection, ServerType } from '@shared/types'
import { recommendedJavaFor } from '@shared/minecraft'
import { openZip } from './zip'
import { parseProperties } from './ConfigParser'

const VERSION_RE = /(?:^|[-_ .])((?:1\.\d{1,2}(?:\.\d{1,2})?)|(?:2\d\.\d{1,2}(?:\.\d{1,2})?))(?=$|[-_ .+])/

export function versionFromFileName(name: string): string | null {
  const m = VERSION_RE.exec(name.replace(/\.jar$/i, ''))
  return m ? m[1] : null
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

/** Modern Forge/NeoForge servers start with `@libraries/.../<os>_args.txt`. */
export async function findArgsFile(dir: string): Promise<{ type: ServerType; file: string; version: string } | null> {
  const argsName = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt'
  const roots: [ServerType, string][] = [
    ['neoforge', 'libraries/net/neoforged/neoforge'],
    ['neoforge', 'libraries/net/neoforged/forge'],
    ['forge', 'libraries/net/minecraftforge/forge']
  ]
  for (const [type, rel] of roots) {
    const versions = (await listDir(join(dir, rel))).sort().reverse()
    for (const v of versions) {
      if (existsSync(join(dir, rel, v, argsName))) {
        let mc = ''
        if (type === 'forge') mc = v.split('-')[0]
        else {
          const p = v.split('.')
          if (Number(p[0]) >= 26) mc = p[2] === '0' ? `${p[0]}.${p[1]}` : `${p[0]}.${p[1]}.${p[2]}`
          else mc = p[1] === '0' ? `1.${p[0]}` : `1.${p[0]}.${p[1]}`
        }
        return { type, file: `${rel}/${v}/${argsName}`, version: mc }
      }
    }
  }
  return null
}

function scoreJar(name: string, type: ServerType): number {
  const n = name.toLowerCase()
  if (/installer|shim|\.disabled/.test(n)) return -100
  let s = 0
  if (n.includes(type)) s += 50
  if (/server/.test(n)) s += 10
  if (/launch/.test(n)) s += 20
  if (/paper|purpur|spigot|fabric|quilt|forge|minecraft_server/.test(n)) s += 15
  return s
}

async function versionFromJar(jarPath: string): Promise<string | null> {
  try {
    const zip = await openZip(jarPath)
    try {
      const buf = await zip.read('version.json', 256 * 1024)
      if (buf) {
        const json = JSON.parse(buf.toString('utf8')) as { id?: string; name?: string }
        return json.id ?? json.name ?? null
      }
    } finally {
      zip.close()
    }
  } catch {
    /* not a zip */
  }
  return null
}

export async function inspectServerFolder(directory: string): Promise<FolderInspection> {
  const exists = existsSync(directory)
  const files = await listDir(directory)
  const has = (f: string): boolean => files.includes(f)
  const jars = files.filter((f) => f.toLowerCase().endsWith('.jar'))

  let type: ServerType = 'unknown'
  const args = await findArgsFile(directory)
  if (args) type = args.type
  else if (has('.fabric') || has('fabric-server-launch.jar') || jars.some((j) => /fabric/i.test(j))) type = 'fabric'
  else if (has('quilt-server-launch.jar') || jars.some((j) => /quilt/i.test(j))) type = 'quilt'
  else if (jars.some((j) => /^forge-/i.test(j)) || existsSync(join(directory, 'libraries/net/minecraftforge')))
    type = 'forge'
  else if (has('purpur.yml') || jars.some((j) => /purpur/i.test(j))) type = 'purpur'
  else if (existsSync(join(directory, 'config/paper-global.yml')) || has('paper.yml') || jars.some((j) => /paper/i.test(j)))
    type = 'paper'
  else if (has('spigot.yml') || jars.some((j) => /spigot|craftbukkit/i.test(j))) type = 'spigot'
  else if (jars.length > 0) type = 'vanilla'

  const jarCandidates = [...jars].sort((a, b) => scoreJar(b, type) - scoreJar(a, type))
  if (args) jarCandidates.unshift(args.file)
  const suggestedJar = jarCandidates[0] ?? ''

  // Version: latest.log is the most reliable source, then file names, then version.json in the jar.
  let version = args?.version ?? ''
  if (!version && existsSync(join(directory, 'logs/latest.log'))) {
    try {
      const log = (await readFile(join(directory, 'logs/latest.log'), 'utf8')).slice(0, 200_000)
      version = /Starting minecraft server version (\S+)/.exec(log)?.[1] ?? ''
    } catch {
      /* ignore */
    }
  }
  if (!version) {
    for (const j of jarCandidates) {
      const v = versionFromFileName(j)
      if (v) {
        version = v
        break
      }
    }
  }
  if (!version && suggestedJar.endsWith('.jar')) version = (await versionFromJar(join(directory, suggestedJar))) ?? ''

  let eulaAccepted = false
  if (has('eula.txt')) {
    try {
      eulaAccepted = /^\s*eula\s*=\s*true\s*$/im.test(await readFile(join(directory, 'eula.txt'), 'utf8'))
    } catch {
      /* ignore */
    }
  }

  let levelName = 'world'
  if (has('server.properties')) {
    try {
      levelName = parseProperties(await readFile(join(directory, 'server.properties'), 'utf8'))['level-name'] || 'world'
    } catch {
      /* ignore */
    }
  }

  let memoryMaxGB: number | undefined
  if (has('user_jvm_args.txt')) {
    try {
      const m = /-Xmx(\d+)([gGmM])/.exec(await readFile(join(directory, 'user_jvm_args.txt'), 'utf8'))
      if (m) memoryMaxGB = m[2].toLowerCase() === 'g' ? Number(m[1]) : Math.max(1, Math.round(Number(m[1]) / 1024))
    } catch {
      /* ignore */
    }
  }

  let iconDataUrl: string | undefined
  if (has('server-icon.png')) {
    try {
      const st = await stat(join(directory, 'server-icon.png'))
      if (st.size < 512 * 1024)
        iconDataUrl = `data:image/png;base64,${(await readFile(join(directory, 'server-icon.png'))).toString('base64')}`
    } catch {
      /* ignore */
    }
  }

  return {
    directory,
    exists,
    suggestedName: basename(directory),
    type,
    version,
    jarCandidates,
    suggestedJar,
    hasEula: has('eula.txt'),
    eulaAccepted,
    hasProperties: has('server.properties'),
    hasWorld: existsSync(join(directory, levelName, 'level.dat')),
    recommendedJava: recommendedJavaFor(version),
    memoryMaxGB,
    iconDataUrl
  }
}
