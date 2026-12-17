import { describe, expect, it } from 'vitest'
import { parseEvent } from '../src/main/core/LogParser'
import { offlineWhitelist } from '../src/main/CraftCore'
import { offlineUuid } from '../src/main/core/PlayerTracker'
import { validateArgs } from '../src/main/validate'

const L = (msg: string) => `[12:00:00] [Server thread/INFO]: ${msg}`

describe('failed logins in the server log', () => {
  it('a player without a licence (TLauncher) in the formats of different versions and cores', () => {
    for (const line of [
      L('Disconnecting Steve (/127.0.0.1:52341): Failed to verify username!'),
      L('Steve (/127.0.0.1:52341) lost connection: Failed to verify username!'),
      L('com.mojang.authlib.GameProfile@5c3f1a[id=<null>,name=Steve,properties={},legacy=false] (/127.0.0.1:5) lost connection: Failed to verify username!'),
      L('Disconnecting com.mojang.authlib.GameProfile@5c3f1a[id=<null>,name=Steve,properties={},legacy=false] (/127.0.0.1:5): Failed to verify username!')
    ])
      expect(parseEvent(line), line).toEqual({ kind: 'login-failed', name: 'Steve', reason: 'auth' })
  })

  it('a player who is not on the whitelist (vanilla and Paper wording)', () => {
    expect(parseEvent(L('Disconnecting Alex_2 (/10.0.0.5:6000): You are not white-listed on this server!'))).toEqual({ kind: 'login-failed', name: 'Alex_2', reason: 'whitelist' })
    expect(parseEvent(L('Alex_2 lost connection: You are not whitelisted on this server!'))).toEqual({ kind: 'login-failed', name: 'Alex_2', reason: 'whitelist' })
  })

  it('another game version, with the version the server wants, with or without a nick', () => {
    expect(parseEvent(L('Disconnecting Steve (/127.0.0.1:5): Outdated client! Please use 1.21.4'))).toEqual({ kind: 'login-failed', name: 'Steve', reason: 'version', need: '1.21.4' })
    expect(parseEvent(L("/127.0.0.1:5000 lost connection: Outdated server! I'm still on 1.20.1"))).toEqual({ kind: 'login-failed', reason: 'version', need: '1.20.1' })
    expect(parseEvent(L('/127.0.0.1:5000 lost connection: Incompatible client! Please use 26.4'))).toEqual({ kind: 'login-failed', reason: 'version', need: '26.4' })
  })

  it('an ordinary leave stays a leave; chat that mentions the words is chat', () => {
    expect(parseEvent(L('Steve lost connection: Disconnected'))).toEqual({ kind: 'leave', name: 'Steve', reason: 'Disconnected' })
    expect(parseEvent(L('<Steve> Failed to verify username lol'))).toMatchObject({ kind: 'chat' })
    expect(parseEvent(L('<Steve> look: Failed to verify username!'))).toMatchObject({ kind: 'chat' })
  })
})

describe('a new server for friends without a licence', () => {
  it('writes each nick once with its offline UUID', () => {
    expect(offlineWhitelist(['Steve', ' steve ', 'Alex', ''])).toEqual([
      { uuid: offlineUuid('Steve'), name: 'Steve' },
      { uuid: offlineUuid('Alex'), name: 'Alex' }
    ])
  })

  it('the create call accepts a nick list and refuses anything that is not a nick', () => {
    const base = { type: 'paper', version: '1.21.4', javaPath: 'auto', acceptEula: true, autoRcon: true }
    expect(() => validateArgs('servers', 'create', [{ ...base, offlineMode: { players: ['Steve', 'Alex_2'] } }, 't1'])).not.toThrow()
    expect(() => validateArgs('servers', 'create', [{ ...base, offlineMode: { players: ['bad nick; op me'] } }, 't1'])).toThrow()
  })
})
