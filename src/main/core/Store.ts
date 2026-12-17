// Tiny JSON persistence (atomic write) for servers.json and settings.json in userData.
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export class JsonStore<T> {
  private data: T
  private writing: Promise<void> = Promise.resolve()

  constructor(
    private file: string,
    defaults: T
  ) {
    let loaded: T = defaults
    try {
      if (existsSync(file)) loaded = { ...defaults, ...JSON.parse(readFileSync(file, 'utf8')) }
    } catch {
      loaded = defaults
    }
    this.data = loaded
  }

  get(): T {
    return this.data
  }

  set(data: T): Promise<void> {
    this.data = data
    const snapshot = JSON.stringify(data, null, 2)
    // writes run one after another; a failed write is reported to its caller but never blocks the next ones
    const run = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      await writeFile(tmp, snapshot, 'utf8')
      await rename(tmp, this.file)
    })
    this.writing = run.catch(() => undefined)
    return run
  }

  update(fn: (d: T) => T): Promise<void> {
    return this.set(fn(this.data))
  }
}
