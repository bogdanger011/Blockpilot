// What happens after an uncaught exception, a rejected promise nobody handled, or a stop signal.
import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFatalHandlers, type FatalOptions } from '../src/main/fatal'
import { ServerProcessManager } from '../src/main/core/ServerProcessManager'

function setup(over: Partial<FatalOptions> = {}) {
  const target = new EventEmitter()
  const logs: string[] = []
  const exits: number[] = []
  const reports: unknown[] = []
  const notes: unknown[] = []
  let shutdowns = 0
  const guard = installFatalHandlers({
    log: { error: (m) => void logs.push(m) },
    shutdown: async () => void shutdowns++,
    exit: (c) => void exits.push(c),
    report: (e) => void reports.push(e),
    notify: (e) => void notes.push(e),
    target: target as unknown as NodeJS.Process,
    ...over
  })
  return { target, guard, logs, exits, reports, notes, shutdowns: () => shutdowns }
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

describe('fatal errors', () => {
  it('an uncaught exception stops the servers once, reports and exits with code 1', async () => {
    const s = setup()
    s.target.emit('uncaughtException', new Error('boom'))
    expect(s.guard.stopping).toBe(true)
    await tick()
    expect(s.shutdowns()).toBe(1)
    expect(s.exits).toEqual([1])
    expect((s.reports[0] as Error).message).toBe('boom')
    expect(s.logs[0]).toMatch(/Uncaught exception/)
  })

  it('another exception during the shutdown does not start a second one', async () => {
    let release!: () => void
    let calls = 0
    const s = setup({ shutdown: () => (calls++, new Promise<void>((r) => (release = r))) })
    s.target.emit('uncaughtException', new Error('first'))
    s.target.emit('uncaughtException', new Error('second'))
    await tick()
    expect(calls).toBe(1)
    expect(s.exits).toEqual([])
    expect(s.logs.some((l) => /during shutdown/.test(l))).toBe(true)
    release()
    await tick()
    expect(s.exits).toEqual([1])
    expect((s.reports[0] as Error).message).toBe('first')
  })

  it('a storm of exceptions during the shutdown exits right away', async () => {
    const s = setup({ shutdown: () => new Promise<void>(() => undefined), maxNestedErrors: 3, timeoutMs: 10_000 })
    for (let i = 0; i < 4; i++) s.target.emit('uncaughtException', new Error(`e${i}`))
    expect(s.exits).toEqual([1])
  })

  it('a shutdown that hangs is cut off by the time limit', async () => {
    const s = setup({ shutdown: () => new Promise<void>(() => undefined), timeoutMs: 50 })
    s.target.emit('uncaughtException', new Error('boom'))
    await tick(120)
    expect(s.exits).toEqual([1])
    expect(s.logs.some((l) => /did not finish/.test(l))).toBe(true)
  })

  it('a shutdown that fails still exits, with code 1', async () => {
    const s = setup({
      shutdown: async () => {
        throw new Error('stopAll failed')
      }
    })
    await s.guard.stop('SIGTERM')
    expect(s.exits).toEqual([1])
    expect(s.logs.some((l) => /Shutdown \(SIGTERM\) failed/.test(l))).toBe(true)
    expect(s.reports).toEqual([]) // a stop request is not a crash
  })

  it('a normal stop exits with 0, once, and later stop requests wait for it', async () => {
    const s = setup()
    await Promise.all([s.guard.stop('SIGINT'), s.guard.stop('SIGTERM')])
    expect(s.shutdowns()).toBe(1)
    expect(s.exits).toEqual([0])
  })

  it('a rejected promise nobody handled is logged and shown, but does not stop the app', async () => {
    const s = setup()
    s.target.emit('unhandledRejection', new Error('router went away'))
    await tick()
    expect(s.logs).toEqual(['Unhandled promise rejection'])
    expect((s.notes[0] as Error).message).toBe('router went away')
    expect(s.exits).toEqual([])
    expect(s.guard.stopping).toBe(false)
  })

  it('a report that throws does not keep the process alive', async () => {
    const s = setup({
      report: () => {
        throw new Error('no display')
      }
    })
    s.target.emit('uncaughtException', new Error('boom'))
    await tick()
    expect(s.exits).toEqual([1])
  })

  it('dispose removes the handlers', () => {
    const s = setup()
    s.guard.dispose()
    expect(s.target.listenerCount('uncaughtException')).toBe(0)
    expect(s.target.listenerCount('unhandledRejection')).toBe(0)
  })
})

describe('servers while the app shuts down', () => {
  it('refuse to start, so nothing new is left running after the shutdown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bp-closing-'))
    mkdirSync(join(dir, 'srv'))
    writeFileSync(join(dir, 'srv', 'server.jar'), 'x')
    writeFileSync(join(dir, 'srv', 'eula.txt'), 'eula=true')
    const pm = new ServerProcessManager({ stopTimeoutSec: () => 5, onConfigChange: () => undefined })
    const s = pm.add({ id: 'a', name: 'A', directory: join(dir, 'srv'), jarFile: 'server.jar', javaPath: 'java', memoryMinGB: 0, memoryMaxGB: 1, jvmArgs: '', serverArgs: 'nogui', type: 'vanilla', version: '1.21.1', autoRcon: false, autoRestart: false, createdAt: 0 } as never)
    pm.closing = true
    await expect(s.start()).rejects.toThrow(/CLOSING/)
    expect(s.isRunning()).toBe(false)
  })
})
