// Journal for calls made from the desktop app: every method the 24/7 panel's policy marks as
// state-changing (`audit: true`) is written with its result. The 24/7 panel journals its own calls
// (with the user and IP), so this wrapper is used only for the local window.
import type { ApiImpl } from '@shared/api'
import { ruleOf } from '../headless/policy'
import { auditDetail, type AuditLog } from './core/AuditLog'

export function withAudit(api: ApiImpl, audit: AuditLog): ApiImpl {
  const out: Record<string, Record<string, (...a: unknown[]) => unknown>> = {}
  for (const [ns, methods] of Object.entries(api)) {
    out[ns] = {}
    for (const [m, fn] of Object.entries(methods as Record<string, (...a: unknown[]) => unknown>)) {
      const rule = ruleOf(ns, m)
      if (!rule?.audit) {
        out[ns][m] = fn
        continue
      }
      out[ns][m] = async (...args: unknown[]) => {
        const serverId = rule.server !== undefined && typeof args[rule.server] === 'string' && (args[rule.server] as string).length <= 64 ? (args[rule.server] as string) : undefined
        const base = { action: `${ns}.${m}`, source: 'local' as const, serverId, detail: auditDetail(ns, m, args) }
        try {
          const r = await fn(...args)
          audit.add({ ...base, ok: true })
          return r
        } catch (err) {
          audit.add({ ...base, ok: false, error: (err as Error)?.message ?? String(err) })
          throw err
        }
      }
    }
  }
  return out as unknown as ApiImpl
}
