// Runs the mod doctor for a server and fixes what it can: downloads missing dependencies from Modrinth,
// replaces mods made for another Minecraft version, removes duplicate jars.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ModDoctorReport, ModFixResult, ModIssue } from '@shared/types'
import { checkMods, compareVersions, loaderOf, ModScanner, projectCandidates, type ModDecl } from './ModDoctor'
import { sha1File, type ModManager, type ModServerRef } from './ModManager'
import { env } from './env'
import { getJson } from './http'
import { t } from '@shared/i18n'

const MODRINTH = 'https://api.modrinth.com/v2'

function modrinthLoaders(loader: ModDoctorReport['loader']): string[] {
  return loader === 'quilt' ? ['quilt', 'fabric'] : loader === 'none' ? [] : [loader]
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

export class ModFixer {
  readonly scanner = new ModScanner()

  constructor(private readonly mods: ModManager) {}

  async scan(ref: ModServerRef): Promise<{ report: ModDoctorReport; decls: ModDecl[] }> {
    const loader = loaderOf(ref.type)
    const decls = await this.scanner.scan(ref.dir, loader)
    const issues = loader === 'none' ? [] : checkMods(decls, loader, ref.version)
    return { report: { checkedAt: Date.now(), loader, mods: decls.filter((d) => !d.nested).length, issues }, decls }
  }

  async report(ref: ModServerRef): Promise<ModDoctorReport> {
    return (await this.scan(ref)).report
  }

  /** Modrinth project that has a build of `modId` for this loader and game version. */
  async findProject(ref: ModServerRef, modId: string): Promise<{ id: string; title: string } | null> {
    const loaders = modrinthLoaders(loaderOf(ref.type))
    const params = new URLSearchParams({ loaders: JSON.stringify(loaders), game_versions: JSON.stringify([ref.version]) })
    for (const slug of projectCandidates(modId)) {
      try {
        const versions = await getJson<{ project_id: string }[]>(`${MODRINTH}/project/${encodeURIComponent(slug)}/version?${params}`)
        if (versions.length) {
          const p = await getJson<{ id: string; title: string }>(`${MODRINTH}/project/${versions[0].project_id}`)
          return { id: p.id, title: p.title }
        }
      } catch {
        /* 404: try the next candidate */
      }
    }
    // search, accepting only an exact slug/title match — never install a random lookalike
    const facets = [[`project_type:mod`], loaders.map((l) => `categories:${l}`), [`versions:${ref.version}`]]
    try {
      const res = await getJson<{ hits: { project_id: string; slug: string; title: string }[] }>(
        `${MODRINTH}/search?limit=10&query=${encodeURIComponent(modId.replace(/[_-]/g, ' '))}&facets=${encodeURIComponent(JSON.stringify(facets))}`
      )
      const hit = res.hits.find((h) => norm(h.slug) === norm(modId) || norm(h.title) === norm(modId))
      if (hit) return { id: hit.project_id, title: hit.title }
    } catch {
      /* offline */
    }
    return null
  }

  private async projectOfFile(path: string): Promise<string | null> {
    try {
      const sha1 = await sha1File(path)
      const v = await getJson<{ project_id: string }>(`${MODRINTH}/version_file/${sha1}?algorithm=sha1`)
      return v.project_id
    } catch {
      return null
    }
  }

  private async fixOne(ref: ModServerRef, issue: ModIssue, decls: ModDecl[]): Promise<string[]> {
    const modsDir = join(ref.dir, 'mods')
    switch (issue.kind) {
      case 'missing': {
        const project = await this.findProject(ref, issue.modId)
        if (!project) throw new Error(t("«{0}» не найден на Modrinth для {1} {2} — скачайте его вручную", issue.modId, ref.type, ref.version))
        const files = await this.mods.installModrinth(ref, project.id)
        return files.length ? files : [project.title]
      }
      case 'version': {
        const files = issue.files ?? []
        if (!files.length) throw new Error(t("Не удалось определить файл мода"))
        const out: string[] = []
        for (const f of files) {
          const full = join(modsDir, f)
          if (!existsSync(full)) continue
          const project = await this.projectOfFile(full)
          if (!project) throw new Error(t("{0} нет на Modrinth — обновите его вручную", f))
          const installed = await this.mods.installModrinth(ref, project)
          if (installed.includes(f)) continue // the newest compatible build is the same file
          if (installed.length) await env.trash(full)
          out.push(...installed)
        }
        if (!out.length) throw new Error(t("На Modrinth нет более подходящей версии"))
        return out
      }
      case 'duplicate': {
        const copies = decls.filter((d) => !d.nested && d.id === issue.modId).sort((a, b) => compareVersions(b.version, a.version))
        for (const old of copies.slice(1)) await env.trash(join(modsDir, old.file))
        return [t("оставлен {0}", copies[0].file)]
      }
      default:
        throw new Error(t("Это нужно решить вручную"))
    }
  }

  /** Fixes every fixable error (or only the given mod ids); repeats while fixing reveals new missing mods. */
  async fix(ref: ModServerRef, only?: string[]): Promise<ModFixResult> {
    if (ref.isRunning()) throw new Error(t("Сначала остановите сервер"))
    const fixed: string[] = []
    const failed: ModFixResult['failed'] = []
    const tried = new Set<string>()
    for (let pass = 0; pass < 4; pass++) {
      const { report, decls } = await this.scan(ref)
      const todo = report.issues.filter((i) => i.fixable && !tried.has(`${i.kind}:${i.modId}`) && (!only || only.includes(i.modId)) && (i.severity === 'error' || only))
      if (!todo.length) break
      for (const issue of todo) {
        tried.add(`${issue.kind}:${issue.modId}`)
        try {
          fixed.push(...(await this.fixOne(ref, issue, decls)))
        } catch (e) {
          failed.push({ modId: issue.modId, error: (e as Error).message })
        }
      }
      only = undefined // dependencies of what we installed are fixed too
    }
    return { fixed: [...new Set(fixed)], failed }
  }
}
