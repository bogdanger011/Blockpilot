// Child-process environment for Java (server, Forge/NeoForge installers).
/**
 * Environment for Java: on Linux/macOS without a UTF-8 locale Java cannot open files in folders with
 * non-ASCII names (e.g. a Cyrillic server name), so a UTF-8 locale is added when none is set.
 */
export function javaEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base }
  if (process.platform === 'win32') return env
  const current = env.LC_ALL || env.LC_CTYPE || env.LANG || ''
  if (!/utf-?8/i.test(current)) {
    env.LANG = 'C.UTF-8'
    env.LC_ALL = 'C.UTF-8'
  }
  return env
}
