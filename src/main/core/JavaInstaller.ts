// Automatic Java: works out which Java a Minecraft version needs, reuses a matching installed one,
// otherwise downloads Eclipse Temurin JRE (Adoptium) into <userData>/runtimes/temurin-<major>.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { JavaInstall } from '@shared/types'
import { pickJava, recommendedJavaFor } from '@shared/minecraft'

export { pickJava }
import { downloadFile, getJson } from './http'
import { detectJavaInstalls, probeJava } from './JavaDetector'
import { mojangJavaMajor } from './ServerCatalog'
import { extractZipSafe } from './safeZip'
import { t as tr } from '@shared/i18n'

const JAVA_BIN = process.platform === 'win32' ? 'java.exe' : 'java'

/** Adoptium builds exist for 8, 11, 17, 21, 25…; Java 16 (MC 1.17) is served by 17. */
export function adoptiumFeature(required: number): number {
  if (required <= 8) return 8
  if (required <= 11) return 11
  if (required <= 17) return 17
  if (required <= 21) return 21
  if (required <= 25) return 25
  return required
}

export function adoptiumPlatform(platform = process.platform, arch = process.arch): { os: string; arch: string } {
  const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux'
  const a = arch === 'arm64' ? 'aarch64' : arch === 'ia32' ? 'x32' : 'x64'
  return { os, arch: a }
}

/** Java major a Minecraft version needs (Mojang metadata, falls back to a built-in table). */
export async function javaRequirement(mcVersion: string): Promise<number> {
  const fromMojang = await mojangJavaMajor(mcVersion)
  return fromMojang ?? recommendedJavaFor(mcVersion)
}

async function findJavaBinary(root: string, depth = 0): Promise<string | null> {
  for (const candidate of [join(root, 'bin', JAVA_BIN), join(root, 'Contents', 'Home', 'bin', JAVA_BIN)]) {
    if (existsSync(candidate)) return candidate
  }
  if (depth >= 2) return null
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue
    const found = await findJavaBinary(join(root, e.name), depth + 1)
    if (found) return found
  }
  return null
}

/** java binaries of runtimes BlockPilot installed itself. */
export async function managedJavaBinaries(runtimesDir: string): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(runtimesDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !e.name.startsWith('temurin-') || e.name.endsWith('.tmp')) continue
    const bin = await findJavaBinary(join(runtimesDir, e.name))
    if (bin) out.push(bin)
  }
  return out
}

export async function detectAllJava(runtimesDir: string): Promise<JavaInstall[]> {
  const managed = await managedJavaBinaries(runtimesDir)
  const list = await detectJavaInstalls(managed)
  return list.map((j) => (managed.includes(j.path) ? { ...j, managed: true, vendor: `${j.vendor ?? 'Temurin'} · BlockPilot` } : j))
}

function untar(archive: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('tar', ['-xzf', archive, '-C', dest], { windowsHide: true })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(tr("tar завершился с кодом {0}: {1}", code, err)))))
  })
}

interface AdoptiumAsset {
  binary: { package: { name: string; link: string; checksum: string; size: number } }
  version: { semver: string }
}

export type JavaProgress = (phase: string, progress?: number) => void

/** Downloads and unpacks Temurin for the requirement. Returns the probed install. */
export async function installJava(required: number, runtimesDir: string, onProgress: JavaProgress = () => undefined): Promise<JavaInstall> {
  const feature = adoptiumFeature(required)
  const { os, arch } = adoptiumPlatform()
  onProgress(tr("Поиск Java {0} для {1}/{2}…", feature, os, arch))
  const query = (image: string) =>
    getJson<AdoptiumAsset[]>(`https://api.adoptium.net/v3/assets/latest/${feature}/hotspot?os=${os}&architecture=${arch}&image_type=${image}&vendor=eclipse`)
  let assets = await query('jre')
  if (!assets.length) assets = await query('jdk')
  const pkg = assets[0]?.binary.package
  if (!pkg) throw new Error(tr("Для {0}/{1} нет сборки Java {2}. Установите её вручную с adoptium.net", os, arch, feature))

  await mkdir(runtimesDir, { recursive: true })
  const target = join(runtimesDir, `temurin-${feature}`)
  const tmp = `${target}.tmp`
  const archive = join(runtimesDir, pkg.name)
  const mb = Math.round(pkg.size / 1024 / 1024)
  await downloadFile(pkg.link, archive, {
    hash: { algorithm: 'sha256', expected: pkg.checksum },
    onProgress: (r, t) => onProgress(tr("Загрузка Java {0} ({1} МБ)", feature, mb), t ? r / t : undefined)
  })
  try {
    onProgress(tr("Распаковка Java {0}…", feature))
    await rm(tmp, { recursive: true, force: true })
    await mkdir(tmp, { recursive: true })
    if (pkg.name.endsWith('.zip')) await extractZipSafe(archive, tmp)
    else await untar(archive, tmp)
    await rm(target, { recursive: true, force: true })
    await rename(tmp, target)
  } finally {
    await rm(archive, { force: true })
    await rm(tmp, { recursive: true, force: true })
  }
  const bin = await findJavaBinary(target)
  if (!bin) throw new Error(tr("В архиве Java не найден исполняемый файл"))
  const probe = await probeJava(bin)
  if (!probe) throw new Error(tr("Скачанная Java не запускается: {0}", bin))
  onProgress(tr("Java {0} установлена", probe.version), 1)
  return { ...probe, managed: true, vendor: `${probe.vendor ?? 'Temurin'} · BlockPilot` }
}

/** A matching Java: installed one if possible, otherwise downloaded. */
export async function ensureJava(required: number, runtimesDir: string, onProgress: JavaProgress = () => undefined): Promise<JavaInstall> {
  onProgress(tr("Проверка установленной Java (нужна {0}+)…", required))
  const found = pickJava(await detectAllJava(runtimesDir), required)
  if (found) {
    onProgress(tr("Используется установленная Java {0}", found.version), 1)
    return found
  }
  return installJava(required, runtimesDir, onProgress)
}
