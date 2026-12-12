// What the process does after a failure nobody caught. Shared by the Electron main process and the 24/7 mode.
//
//  uncaughtException  — the stack unwound through code that did not expect it: state may be half-updated, so
//                       the process does not carry on. It stops the Minecraft servers (worlds are saved), flushes
//                       the log and exits with code 1, within a time limit. One shutdown at a time; more
//                       exceptions while it runs are logged, and a storm of them exits at once.
//  unhandledRejection — logged with its stack and shown to the user, but not fatal: in this app they come from
//                       fire-and-forget network calls and timers (a router that went away, a dropped download)
//                       whose failure leaves nothing inconsistent. A thrown exception is what signals a bug.

export interface FatalLog {
  error(message: string, err?: unknown): void
}

export interface FatalOptions {
  log: FatalLog
  /** Stops servers and services; must be safe to call while the app is in an unknown state. */
  shutdown: () => Promise<void>
  exit: (code: number) => void
  /** After the servers are stopped, before exiting after a crash (Electron: an error box). Not for a normal stop. */
  report?: (err: unknown) => void
  /** Shown to the user for a rejected promise nobody handled. */
  notify?: (err: unknown) => void
  /** How long the shutdown may take (a function: read when the shutdown starts). */
  timeoutMs?: number | (() => number)
  /** Exceptions tolerated while shutting down before giving up on a clean stop. */
  maxNestedErrors?: number
  /** For tests: where the handlers attach (default: process). */
  target?: Pick<NodeJS.Process, 'on' | 'off'>
}

export interface FatalGuard {
  /** True from the first fatal error or stop request on: no new operations should start. */
  readonly stopping: boolean
  /** Graceful stop (signal, quit): same single shutdown, exit code 0 unless the stop itself fails. */
  stop(reason: string): Promise<void>
  /** A fatal error: shuts down and exits with code 1. */
  fatal(err: unknown): Promise<void>
  dispose(): void
}

export function installFatalHandlers(o: FatalOptions): FatalGuard {
  const maxNested = o.maxNestedErrors ?? 10
  let running: Promise<void> | null = null
  let failed = false
  let nested = 0
  let exited = false
  let firstError: unknown

  const exit = (code: number) => {
    if (exited) return
    exited = true
    o.exit(code)
  }

  const run = (reason: string, code: number): Promise<void> => {
    if (running) return running
    running = (async () => {
      const timeoutMs = typeof o.timeoutMs === 'function' ? o.timeoutMs() : (o.timeoutMs ?? 90_000)
      let timer: NodeJS.Timeout | undefined
      const timedOut = new Promise<'timeout'>((res) => {
        timer = setTimeout(() => res('timeout'), timeoutMs)
        timer.unref?.()
      })
      try {
        const r = await Promise.race([o.shutdown().then(() => 'done' as const), timedOut])
        if (r === 'timeout') {
          o.log.error(`Shutdown (${reason}) did not finish in ${Math.round(timeoutMs / 1000)} s — exiting anyway`)
          code = 1
        }
      } catch (err) {
        o.log.error(`Shutdown (${reason}) failed`, err)
        code = 1
      } finally {
        clearTimeout(timer)
      }
      if (failed && code === 0) code = 1
      if (failed && !exited) {
        try {
          o.report?.(firstError)
        } catch {
          /* the report itself must not keep the process alive */
        }
      }
      exit(code)
    })()
    return running
  }

  const fatal = (err: unknown): Promise<void> => {
    if (running) {
      nested++
      o.log.error(`Uncaught exception during shutdown (${nested})`, err)
      if (nested >= maxNested) exit(1)
      return running
    }
    failed = true
    firstError = err
    o.log.error('Uncaught exception — stopping servers and exiting', err)
    return run('fatal error', 1)
  }

  const onException = (err: unknown) => void fatal(err)
  const onRejection = (reason: unknown) => {
    o.log.error('Unhandled promise rejection', reason)
    if (running) return
    try {
      o.notify?.(reason)
    } catch {
      /* ignore */
    }
  }
  const target = o.target ?? process
  target.on('uncaughtException', onException)
  target.on('unhandledRejection', onRejection)

  return {
    get stopping() {
      return running !== null
    },
    stop: (reason) => run(reason, 0),
    fatal,
    dispose: () => {
      target.off('uncaughtException', onException)
      target.off('unhandledRejection', onRejection)
    }
  }
}
