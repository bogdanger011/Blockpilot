// Two-factor sign-in of the 24/7 panel: RFC 6238 codes, the two-step login, recovery codes, owner reset.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Auth, base32Encode, totpCode, totpMatch } from '../src/headless/auth'

const PW = 'owner password 123'

describe('TOTP codes', () => {
  it('match the RFC 6238 test vectors (SHA-1, last 6 digits)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'))
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
    expect(totpCode(secret, Math.floor(59 / 30))).toBe('287082')
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804')
    expect(totpCode(secret, Math.floor(1234567890 / 30))).toBe('005924')
    expect(totpCode(secret, Math.floor(2000000000 / 30))).toBe('279037')
  })

  it('accept one step of clock drift either way, never an already used step, never junk', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'))
    const now = 1_234_567_890_000
    const step = Math.floor(now / 30_000)
    expect(totpMatch(secret, totpCode(secret, step - 1), now)).toBe(step - 1)
    expect(totpMatch(secret, totpCode(secret, step + 1), now)).toBe(step + 1)
    expect(totpMatch(secret, totpCode(secret, step - 2), now)).toBeNull()
    expect(totpMatch(secret, totpCode(secret, step), now, step)).toBeNull()
    expect(totpMatch(secret, '12a456', now)).toBeNull()
  })
})

describe('two-step login', () => {
  let clock = 1_800_000_000_000
  const auth = new Auth(join(mkdtempSync(join(tmpdir(), 'bp-2fa-')), 'web-auth.json'), () => clock)
  auth.setPassword(PW)
  const owner = () => auth.users().find((u) => u.username === 'owner')!
  const stored = () => auth.user(owner().id)!
  const codeNow = (secret: string) => totpCode(secret, Math.floor(clock / 30_000))
  let secret = ''
  let recovery: string[] = []

  it('needs a code from the scanned secret to switch on, then gives 10 recovery codes', () => {
    const b = auth.twoFactorBegin(stored())
    secret = b.secret
    expect(b.uri).toContain(`secret=${secret}`)
    expect(() => auth.twoFactorEnable(stored(), '000000')).toThrow()
    recovery = auth.twoFactorEnable(stored(), codeNow(secret))
    expect(recovery).toHaveLength(10)
    expect(auth.twoFactorStatus(stored())).toEqual({ enabled: true, recoveryLeft: 10 })
    expect(owner().twoFactor).toBe(true)
  })

  it('asks for the code after the right password; a wrong code counts as a failed try', () => {
    clock += 60_000
    expect(auth.login(PW, '1.1.1.1', 'test')).toEqual({ needCode: true })
    expect(auth.login('wrong password!!', '1.1.1.1', 'test', '', codeNow(secret)).token).toBeUndefined()
    expect(auth.login(PW, '1.1.1.1', 'test', '', '000000')).toEqual({ wrongCode: true })
    const ok = auth.login(PW, '1.1.1.1', 'test', '', codeNow(secret))
    expect(ok.token).toBeTruthy()
    // the same code cannot be used twice (someone who saw it on the screen)
    expect(auth.login(PW, '1.1.1.2', 'test', '', codeNow(secret))).toEqual({ wrongCode: true })
  })

  it('takes each recovery code once', () => {
    clock += 60_000
    expect(auth.login(PW, '2.2.2.2', 'test', '', recovery[0].toUpperCase()).token).toBeTruthy()
    expect(auth.login(PW, '2.2.2.3', 'test', '', recovery[0])).toEqual({ wrongCode: true })
    expect(auth.twoFactorStatus(stored()).recoveryLeft).toBe(9)
  })

  it('switching off needs the password and a code', () => {
    clock += 60_000
    expect(() => auth.twoFactorDisable(stored(), 'nope nope nope', codeNow(secret))).toThrow()
    expect(() => auth.twoFactorDisable(stored(), PW, '000000')).toThrow()
    auth.twoFactorDisable(stored(), PW, recovery[1])
    expect(auth.twoFactorStatus(stored()).enabled).toBe(false)
    expect(auth.login(PW, '3.3.3.3', 'test').token).toBeTruthy()
  })

  it('resetting the password on the server console also clears 2FA (lost phone)', () => {
    clock += 60_000
    auth.twoFactorEnable(stored(), (auth.twoFactorBegin(stored()), codeNow(auth.twoFactorBegin(stored()).secret)))
    expect(auth.twoFactorStatus(stored()).enabled).toBe(true)
    auth.setPassword('a brand new password')
    expect(auth.twoFactorStatus(stored()).enabled).toBe(false)
  })
})
