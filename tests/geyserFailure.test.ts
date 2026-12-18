import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseGeyserFailure } from '../src/main/core/Bedrock'
import { parseEvent } from '../src/main/core/LogParser'

describe('Geyser that failed to start', () => {
  it('a real Purpur 26.4 log: Geyser is too old for this Minecraft version', () => {
    const log = readFileSync(join(__dirname, 'fixtures-geyser-26.4-failure.txt'), 'utf8')
    expect(parseGeyserFailure(log)).toEqual({ version: true })
  })
  it('another failure is reported without blaming the version; a healthy log is fine', () => {
    expect(parseGeyserFailure('[15:13:26] [Server thread/ERROR]: Error occurred while enabling Geyser-Spigot v2.12.2-SNAPSHOT (Is it up to date?)\njava.lang.IllegalStateException: port in use')).toEqual({ version: false })
    expect(parseGeyserFailure('[15:13:26] [Server thread/INFO]: [Geyser-Spigot] Started Geyser on UDP port 19132')).toBeUndefined()
  })
  it('the console line becomes a plugin-failed event', () => {
    expect(parseEvent('[15:13:26] [Server thread/ERROR]: Error occurred while enabling Geyser-Spigot v2.12.2-SNAPSHOT (Is it up to date?)')).toEqual({ kind: 'plugin-failed', name: 'Geyser-Spigot', version: '2.12.2-SNAPSHOT' })
  })
})
