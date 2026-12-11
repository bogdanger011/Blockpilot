// Reads and writes Java .properties files (server.properties) preserving comments and order.
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'

function unescapeValue(v: string): string {
  return v.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_m, g: string) => {
    if (g[0] === 'u' && g.length === 5) return String.fromCharCode(parseInt(g.slice(1), 16))
    switch (g) {
      case 'n':
        return '\n'
      case 't':
        return '\t'
      case 'r':
        return '\r'
      case 'f':
        return '\f'
      default:
        return g
    }
  })
}

function escapeValue(v: string): string {
  return v
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/:/g, '\\:')
    .replace(/=/g, '\\=')
    .replace(/^ /, '\\ ')
    // Non-ASCII as \uXXXX: works for both the old ISO-8859-1 and the newer UTF-8 reader.
    .replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function escapeKey(k: string): string {
  return k.replace(/([:= \\])/g, '\\$1')
}

interface ParsedLine {
  raw: string
  key?: string
}

function splitKeyValue(line: string): { key: string; value: string } | null {
  const trimmed = line.replace(/^\s+/, '')
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return null
  let i = 0
  let key = ''
  while (i < trimmed.length) {
    const c = trimmed[i]
    if (c === '\\' && i + 1 < trimmed.length) {
      key += trimmed[i] + trimmed[i + 1]
      i += 2
      continue
    }
    if (c === '=' || c === ':' || c === ' ' || c === '\t') break
    key += c
    i++
  }
  // skip separator: whitespace, then at most one '=' or ':', then whitespace
  while (i < trimmed.length && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++
  if (trimmed[i] === '=' || trimmed[i] === ':') i++
  while (i < trimmed.length && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++
  return { key: unescapeValue(key), value: unescapeValue(trimmed.slice(i)) }
}

export function parseProperties(text: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of joinContinuations(text)) {
    const kv = splitKeyValue(line)
    if (kv) result[kv.key] = kv.value
  }
  return result
}

function joinContinuations(text: string): string[] {
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  let acc = ''
  for (const line of lines) {
    const backslashes = /\\*$/.exec(line)?.[0].length ?? 0
    if (backslashes % 2 === 1) {
      acc += (acc ? line.replace(/^\s+/, '') : line).slice(0, -1)
      continue
    }
    out.push(acc ? acc + line.replace(/^\s+/, '') : line)
    acc = ''
  }
  if (acc) out.push(acc)
  return out
}

/** Applies `updates` to the original text, keeping comments, order and unknown keys. */
export function updatePropertiesText(original: string, updates: Record<string, string>): string {
  const lines: ParsedLine[] = joinContinuations(original).map((raw) => {
    const kv = splitKeyValue(raw)
    return { raw, key: kv?.key }
  })
  const pending = new Map(Object.entries(updates))
  const out: string[] = []
  for (const line of lines) {
    if (line.key !== undefined && pending.has(line.key)) {
      out.push(`${escapeKey(line.key)}=${escapeValue(pending.get(line.key)!)}`)
      pending.delete(line.key)
    } else {
      out.push(line.raw)
    }
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  for (const [k, v] of pending) out.push(`${escapeKey(k)}=${escapeValue(v)}`)
  return out.join('\n') + '\n'
}

export async function readPropertiesFile(file: string): Promise<Record<string, string>> {
  if (!existsSync(file)) return {}
  return parseProperties(await readFile(file, 'utf8'))
}

export async function writePropertiesFile(file: string, updates: Record<string, string>): Promise<void> {
  const original = existsSync(file)
    ? await readFile(file, 'utf8')
    : `#Minecraft server properties\n#Created by BlockPilot ${new Date().toISOString()}\n`
  await writeFile(file, updatePropertiesText(original, updates), 'utf8')
}
