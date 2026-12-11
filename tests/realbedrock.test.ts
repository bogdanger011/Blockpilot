// Bedrock one click against REAL servers: installs Geyser + Floodgate, starts the server and pings it
// over UDP with a RakNet "unconnected ping" like the Bedrock client's server list does.
// Run: CC_REAL_SERVER=1 CC_NET=1 CC_TEST_DIR=... npx vitest run tests/realbedrock.test.ts
import { describe, expect, it } from 'vitest'
import { createSocket } from 'node:dgram'
import { createConnection } from 'node:net'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import { installServerSoftware } from '../src/main/core/ServerCatalog'
import { writePropertiesFile } from '../src/main/core/ConfigParser'
import { bedrockStatus, installBedrock } from '../src/main/core/Bedrock'
import type { CatalogType } from '../src/shared/types'

const RUN = process.env.CC_REAL_SERVER === '1' && process.env.CC_NET === '1' && !!process.env.CC_TEST_DIR
const MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex')

function bedrockPing(port: number, timeoutMs = 3000): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = createSocket('udp4')
    const pkt = Buffer.alloc(1 + 8 + 16 + 8)
    pkt[0] = 0x01
    pkt.writeBigInt64BE(BigInt(Date.now()), 1)
    MAGIC.copy(pkt, 9)
    pkt.writeBigInt64BE(42n, 25)
    const done = (v: string | null) => {
      clearTimeout(timer)
      sock.close()
      resolve(v)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    sock.on('message', (m) => {
      if (m[0] !== 0x1c) return
      const len = m.readUInt16BE(33)
      done(m.subarray(35, 35 + len).toString('utf8'))
    })
    sock.send(pkt, port, '127.0.0.1')
  })
}

/** New Geyser (NetherNet transport) answers with its built-in signaling server over TCP on the Bedrock port. */
function tcpOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(port, '127.0.0.1', () => {
      s.destroy()
      resolve(true)
    })
    s.on('error', () => resolve(false))
  })
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs: number, label: string): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v as T
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout: ${label}`)
    await new Promise((r) => setTimeout(r, 1000))
  }
}

describe.skipIf(!RUN)('real Bedrock (Geyser + Floodgate)', () => {
  for (const [type, version, port] of [
    ['paper', '1.21.1', 25631],
    ['fabric', '1.21.1', 25632]
  ] as [CatalogType, string, number][]) {
    it(`${type} ${version}: one click → Geyser listens for Bedrock`, async () => {
      const base = process.env.CC_TEST_DIR!
      const dir = join(base, `bedrock-${type}`)
      mkdirSync(dir, { recursive: true })
      const sw = await installServerSoftware(type, version, dir, 'java', () => undefined)
      await writePropertiesFile(join(dir, 'server.properties'), { 'server-port': String(port), 'level-type': 'minecraft:flat', 'generate-structures': 'false' })
      const core = new CraftCore({ dataDir: join(base, `appdata-bedrock-${type}`), emit: () => undefined })
      const created = await core.addServer({ name: `Bedrock ${type}`, directory: dir, jarFile: sw.jarFile, javaPath: 'java', memoryMaxGB: 2, type, version, autoRcon: true, acceptEula: true })
      const id = created.config.id
      const ref = core.modRef(id)
      expect((await bedrockStatus(ref)).geyser).toBe(false)
      const files = await installBedrock(ref, core.mods)
      console.log(type, 'installed:', files)
      const st = await bedrockStatus(ref)
      expect(st.geyser && st.floodgate).toBe(true)
      const s = core.server(id)
      try {
        await core.startServer(id)
        await waitFor(() => s.state.status === 'online', 400_000, 'online')
        const probe = await waitFor(async () => (await bedrockPing(19132)) ?? ((await tcpOpen(19132)) ? 'nethernet-signaling' : null), 90_000, 'bedrock listener')
        console.log(type, 'bedrock listener →', probe)
        expect(probe.startsWith('MCPE;') || probe === 'nethernet-signaling').toBe(true)
        const log = s.getLogs().map((l) => l.text).join('\n')
        expect(log).not.toMatch(/Please install ViaVersion/)
        expect(/floodgate/i.test(log)).toBe(true)
        expect((await bedrockStatus(ref)).configured).toBe(true)
        const cfgDir = type === 'paper' ? join(dir, 'plugins', 'Geyser-Spigot') : join(dir, 'config', 'Geyser-Fabric')
        const cfg = readFileSync(join(cfgDir, 'config.yml'), 'utf8')
        console.log(type, 'auth-type:', /auth-type:\s*(\w+)/.exec(cfg)?.[1], '| folder:', readdirSync(join(dir, type === 'paper' ? 'plugins' : 'mods')).filter((f) => f.endsWith('.jar')))
      } finally {
        await core.shutdown()
      }
    }, 900_000)
  }
})
