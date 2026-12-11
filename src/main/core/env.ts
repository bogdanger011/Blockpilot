// Platform abstraction so core modules stay testable in plain Node (no Electron imports here).
import { rm } from 'node:fs/promises'

export interface PlatformEnv {
  /** Move a file/folder to the OS trash (Electron: shell.trashItem); defaults to permanent delete. */
  trash(path: string): Promise<void>
  /** HTTP implementation (Electron: net.fetch, respects system proxy). */
  fetch: typeof fetch
  userAgent: string
}

export const env: PlatformEnv = {
  trash: (p) => rm(p, { recursive: true, force: true }),
  fetch: (input, init) => globalThis.fetch(input, init),
  userAgent: 'BlockPilot/1.0.0 (desktop Minecraft server panel)'
}

export function configureEnv(patch: Partial<PlatformEnv>): void {
  Object.assign(env, patch)
}
