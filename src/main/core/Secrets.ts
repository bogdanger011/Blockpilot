// Small encrypted store for user secrets (CurseForge API key…): OS keychain/DPAPI through `protect` when available.
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface SecretProtect {
  available(): boolean
  encrypt(s: string): string
  decrypt(s: string): string
}

type Stored = Record<string, { value: string; protected: boolean }>

export class Secrets {
  private data: Stored = {}

  constructor(
    private readonly file: string,
    private readonly protect?: SecretProtect
  ) {
    try {
      if (existsSync(file)) this.data = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      this.data = {}
    }
  }

  get(name: string): string | undefined {
    const e = this.data[name]
    if (!e) return undefined
    try {
      return e.protected && this.protect ? this.protect.decrypt(e.value) : e.value
    } catch {
      return undefined
    }
  }

  has(name: string): boolean {
    return this.get(name) !== undefined
  }

  async set(name: string, value: string | undefined): Promise<void> {
    if (!value) delete this.data[name]
    else {
      const p = !!this.protect?.available()
      this.data[name] = { value: p ? this.protect!.encrypt(value) : value, protected: p }
    }
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    await writeFile(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, this.file)
  }
}
