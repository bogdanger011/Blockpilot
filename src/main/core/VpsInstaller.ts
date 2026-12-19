// "Server 24/7": installs the BlockPilot web panel on a VPS (Oracle Cloud Free Tier or any Ubuntu/Debian
// machine) over SSH from the desktop app: connect with the key the cloud gave, upload the 24/7 package,
// run install-linux.sh with sudo, read the panel password. The host key is pinned on first contact (TOFU).
// The panel listens on the VPS's 127.0.0.1 only: this app opens it through an SSH tunnel (openPanelTunnel).
import { createHash, createPrivateKey, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createConnection, createServer, type AddressInfo } from 'node:net'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import type { Client as SshClient, ConnectConfig, SFTPWrapper } from 'ssh2'
import type { VpsResult, VpsTarget } from '@shared/types'
import { t } from '@shared/i18n'

export interface VpsCredentials extends VpsTarget {
  /** Private key file (the .key Oracle gives) — or a password for other VPS providers. */
  keyPath?: string
  password?: string
  keyPassphrase?: string
}

export type VpsLog = (line: string, step?: VpsStep) => void
export type VpsStep = 'connect' | 'check' | 'upload' | 'files' | 'node' | 'service' | 'firewall' | 'panel' | 'done'

const HOST_RE = /^(?:[a-z0-9-]+\.)*[a-z0-9-]+$|^\d{1,3}(?:\.\d{1,3}){3}$|^\[?[0-9a-f:]+\]?$/i
const USER_RE = /^[a-z_][a-z0-9_.-]{0,31}$/i

export function validateTarget(c: VpsCredentials): void {
  if (!c.host || c.host.length > 253 || !HOST_RE.test(c.host.trim())) throw new Error(t("Неверный адрес сервера"))
  if (!USER_RE.test(c.user ?? '')) throw new Error(t("Неверное имя пользователя"))
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) throw new Error(t("Неверный порт SSH"))
  if (!c.keyPath && !c.password) throw new Error(t("Укажите файл ключа или пароль"))
}

/** Reads the private key the cloud gave; refuses anything that is not one (no reading of random files). */
export async function readPrivateKey(path: string): Promise<Buffer> {
  const st = await stat(path).catch(() => null)
  if (!st) throw new Error(t("Файл ключа не найден: {0}. Его переместили или удалили — выберите файл ключа заново.", path))
  if (!st.isFile() || st.size > 32 * 1024) throw new Error(t("Это не файл ключа SSH"))
  const buf = await readFile(path)
  const text = buf.toString('utf8')
  if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text)) {
    if (/ssh-(rsa|ed25519)|ecdsa-sha2/.test(text)) throw new Error(t("Это публичный ключ (.pub). Нужен приватный — файл, который вы сохранили кнопкой «Save private key»"))
    throw new Error(t("Это не файл ключа SSH"))
  }
  return buf
}

/**
 * ssh2 reads OpenSSH and PKCS#1/SEC1 keys but not PKCS#8 — and PKCS#8 ("BEGIN PRIVATE KEY") is exactly what
 * Oracle Cloud's "Generate a key pair for me" saves. Convert those with Node's crypto.
 */
export function normalizeKey(key: Buffer, passphrase?: string): { key: Buffer; passphrase?: string } {
  const text = key.toString('utf8')
  if (!/-----BEGIN (ENCRYPTED )?PRIVATE KEY-----/.test(text)) return { key, passphrase }
  let k
  try {
    k = createPrivateKey({ key: text, format: 'pem', passphrase })
  } catch (e) {
    if (/ENCRYPTED/.test(text) && !passphrase) throw new Error(t("Ключ защищён паролем (passphrase) — введите его."))
    throw new Error(t("Не удалось прочитать ключ: {0}", (e as Error).message))
  }
  if (k.asymmetricKeyType === 'rsa') return { key: Buffer.from(k.export({ type: 'pkcs1', format: 'pem' }) as string) }
  if (k.asymmetricKeyType === 'ec') return { key: Buffer.from(k.export({ type: 'sec1', format: 'pem' }) as string) }
  throw new Error(t("Тип ключа {0} в формате PKCS#8 не поддерживается. Создайте ключ RSA (на Oracle — «Generate a key pair for me»).", k.asymmetricKeyType ?? '?'))
}

export function fingerprint(key: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
}

/** Human advice for the errors people actually hit. */
export function explainSshError(err: Error & { level?: string; code?: string }): string {
  const m = err.message || String(err)
  if (err.level === 'client-authentication' || /All configured authentication methods failed/i.test(m))
    return t("Сервер не принял ключ. Проверьте имя пользователя (на Oracle с Ubuntu это ubuntu, с Oracle Linux — opc) и что выбран именно тот .key, который скачали при создании сервера.")
  if (err.level === 'client-timeout' || /Timed out while waiting for handshake|ETIMEDOUT/i.test(m))
    return t("Сервер не отвечает. Проверьте IP-адрес и что сервер в статусе Running (запуск занимает пару минут).")
  if (/ECONNREFUSED/i.test(m)) return t("Сервер отклонил подключение к порту SSH. Подождите минуту после создания сервера и попробуйте снова.")
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return t("Адрес не найден. Скопируйте Public IP address со страницы сервера.")
  if (/Encrypted private key detected|passphrase/i.test(m)) return t("Ключ защищён паролем (passphrase) — введите его.")
  if (/Cannot parse privateKey/i.test(m)) return t("Не удалось прочитать ключ. Нужен файл приватного ключа (.key или .pem).")
  return m
}

interface Session {
  exec(cmd: string, onData?: (s: string) => void, stdin?: string): Promise<{ code: number; out: string }>
  sftp(): Promise<SFTPWrapper>
  /** A TCP stream to 127.0.0.1:`port` on the server (SSH direct-tcpip). */
  forward(port: number): Promise<NodeJS.ReadWriteStream & { close(): void }>
  onClose(fn: () => void): void
  end(): void
  fingerprint: string
}

async function connect(c: VpsCredentials, pinned: string | undefined, onFingerprint: (fp: string) => void): Promise<Session> {
  const { Client } = await import('ssh2')
  const client: SshClient = new Client()
  let seen = ''
  const cfg: ConnectConfig = {
    host: c.host.trim(),
    port: c.port,
    username: c.user,
    readyTimeout: 25_000,
    keepaliveInterval: 15_000,
    hostVerifier: (key: Buffer) => {
      seen = fingerprint(key)
      return !pinned || pinned === seen
    }
  }
  if (c.keyPath) {
    const k = normalizeKey(await readPrivateKey(c.keyPath), c.keyPassphrase || undefined)
    cfg.privateKey = k.key
    if (k.passphrase) cfg.passphrase = k.passphrase
  } else cfg.password = c.password
  await new Promise<void>((resolve, reject) => {
    client.once('ready', () => resolve())
    client.once('error', (e) => {
      if (pinned && seen && seen !== pinned)
        reject(new Error(t("[HOSTKEY] Ключ сервера {0} изменился (был {1}, сейчас {2}). Если вы пересоздали сервер — нажмите «Забыть сервер» и подключитесь заново. Иначе не подключайтесь: это может быть подмена.", c.host, pinned, seen)))
      else reject(new Error(explainSshError(e)))
    })
    try {
      client.connect(cfg)
    } catch (e) {
      reject(new Error(explainSshError(e as Error)))
    }
  })
  onFingerprint(seen)
  return {
    fingerprint: seen,
    exec: (cmd, onData, stdin) =>
      new Promise((resolve, reject) => {
        client.exec(cmd, (err, stream) => {
          if (err) return reject(err)
          let out = ''
          const take = (d: Buffer) => {
            const s = d.toString('utf8')
            out += s
            onData?.(s)
          }
          stream.on('data', take)
          stream.stderr.on('data', take)
          // no exit code = the stream dropped or a signal ended it: never a success
          stream.on('close', (code: number | null) => resolve({ code: code ?? -1, out }))
          if (stdin !== undefined) stream.end(stdin)
        })
      }),
    sftp: () => new Promise((resolve, reject) => client.sftp((err, s) => (err ? reject(err) : resolve(s)))),
    forward: (port) => new Promise((resolve, reject) => client.forwardOut('127.0.0.1', 0, '127.0.0.1', port, (err, ch) => (err ? reject(err) : resolve(ch)))),
    onClose: (fn) => void client.on('close', fn),
    end: () => client.end()
  }
}

/** Files of the 24/7 package (blockpilot-server.cjs, renderer/**, install-linux.sh, blockpilot.service, README.md). */
export async function packageFiles(dir: string): Promise<{ local: string; rel: string }[]> {
  for (const f of ['blockpilot-server.cjs', 'install-linux.sh', 'blockpilot.service']) {
    if (!existsSync(join(dir, f))) throw new Error(t("Нет файлов сервера 24/7 в программе ({0}). Переустановите BlockPilot.", f))
  }
  const out: { local: string; rel: string }[] = []
  const walk = async (abs: string, rel: string) => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(abs, e.name), rel ? `${rel}/${e.name}` : e.name)
      else if (e.isFile()) out.push({ local: join(abs, e.name), rel: rel ? `${rel}/${e.name}` : e.name })
    }
  }
  await walk(dir, '')
  return out.filter((f) => !f.rel.endsWith('.zip'))
}

function sftpCall<T>(fn: (cb: (err: Error | null | undefined, v?: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((err, v) => (err ? reject(err) : resolve(v as T))))
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

export interface InstallOptions {
  /** Make a new panel password even if the server already has accounts (the app has none saved). */
  resetPassword?: boolean
  packageDir: string
  pinned?: string
  onFingerprint: (fp: string) => void
  log: VpsLog
}

/** The failures people hit while installing, in plain words; otherwise the last lines of the log. */
export function explainInstallFailure(code: number, out: string): string {
  const tail = out.trim().split('\n').slice(-3).join(' / ')
  if (/Could not get lock|dpkg was interrupted|Unable to acquire the dpkg/i.test(out))
    return t("Сервер ещё устанавливает свои обновления (это бывает первые 10–15 минут после создания). Подождите пару минут и нажмите «Установить» снова.")
  if (/Could not resolve host|curl: \(6\)|curl: \(7\)|curl: \(28\)|Temporary failure in name resolution/i.test(out))
    return t("Сервер не смог скачать Node.js: нет доступа в интернет или не работает DNS. Подождите минуту и попробуйте снова.")
  if (/No space left on device/i.test(out)) return t("На сервере закончилось место на диске.")
  if (/Unsupported CPU/i.test(out)) return t("Процессор сервера не поддерживается: нужен x86_64 или ARM64 (Ampere).")
  if (code === -1) return t("Связь с сервером оборвалась во время установки. Нажмите «Установить» снова — продолжится с того же места.")
  return t("Установка не удалась (код {0}). Последние строки: {1}", code, tail)
}

/**
 * Is the game port reachable from the internet? A one-off listener on the server's 25565 (Python, 25 s),
 * and this computer connects to the public address. Undefined when it cannot be tested (no Python, the
 * port is already taken by a running Minecraft server).
 */
export async function checkGamePort(s: { exec(cmd: string): Promise<{ code: number; out: string }> }, host: string, sudo: string, port = 25565): Promise<boolean | undefined> {
  const py = `import socket,sys\ns=socket.socket()\ns.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)\ntry:\n s.bind(('0.0.0.0',${port}))\nexcept OSError:\n print('BP_PORT_BUSY');sys.exit(0)\ns.listen(1)\ns.settimeout(25)\nprint('BP_PORT_LISTEN',flush=True)\ntry:\n c,_=s.accept();c.sendall(b'BP');c.close();print('BP_PORT_HIT')\nexcept Exception:\n print('BP_PORT_NOHIT')`
  const listening = s.exec(`command -v python3 >/dev/null 2>&1 || { echo BP_NO_PYTHON; exit 0; }; ${sudo}timeout 30 python3 -c ${shq(py)}`)
  // give the listener a moment, then knock from here
  await new Promise((r) => setTimeout(r, 2500))
  const knocked = await new Promise<boolean>((resolve) => {
    const sock = createConnection({ host, port, timeout: 7000 })
    let got = ''
    sock.on('data', (d) => {
      got += d.toString()
      if (got.includes('BP')) {
        sock.destroy()
        resolve(true)
      }
    })
    sock.on('timeout', () => {
      sock.destroy()
      resolve(false)
    })
    sock.on('error', () => resolve(false))
    sock.on('close', () => resolve(got.includes('BP')))
  })
  const r = await listening.catch(() => ({ code: 1, out: '' }))
  if (/BP_NO_PYTHON|BP_PORT_BUSY/.test(r.out) || !/BP_PORT_LISTEN/.test(r.out)) return knocked ? true : undefined
  return knocked
}

/** Installs or updates BlockPilot 24/7 on the server. */
export async function installOnVps(c: VpsCredentials, o: InstallOptions): Promise<VpsResult> {
  validateTarget(c)
  const files = await packageFiles(o.packageDir)
  o.log(t("Подключение к {0}@{1}…", c.user, c.host), 'connect')
  const s = await connect(c, o.pinned, o.onFingerprint)
  try {
    o.log(t("Подключено. Отпечаток ключа сервера: {0}", s.fingerprint), 'check')
    const info = await s.exec('uname -sm; . /etc/os-release 2>/dev/null; echo "OS=$ID $VERSION_ID"; free -m | awk \'/^Mem:/{print "MEM="$2}\'; id -u; (sudo -n true 2>/dev/null && echo SUDO=ok) || echo SUDO=no')
    const os = /OS=(\S+) ?(\S*)/.exec(info.out)
    const mem = Number(/MEM=(\d+)/.exec(info.out)?.[1] ?? 0)
    const arch = /Linux (\S+)/.exec(info.out)?.[1] ?? '?'
    const root = /^0$/m.test(info.out)
    if (!/^Linux /m.test(info.out)) throw new Error(t("Это не Linux-сервер. Нужен Ubuntu или Debian."))
    o.log(t("Система: {0} {1}, процессор {2}, память {3} МБ", os?.[1] ?? '?', os?.[2] ?? '', arch, mem), 'check')
    if (os && !/^(ubuntu|debian)$/.test(os[1])) o.log(t("⚠ Проверено на Ubuntu и Debian. На {0} может не заработать.", os[1]))
    if (mem && mem < 3000) o.log(t("⚠ Памяти мало ({0} МБ): хватит только на маленький сервер без модов.", mem))
    if (!root && !/SUDO=ok/.test(info.out)) throw new Error(t("У пользователя {0} нет sudo без пароля. На Oracle входите пользователем ubuntu, на других VPS — root.", c.user))
    const sudo = root ? '' : 'sudo '

    const remote = `/tmp/blockpilot-install-${randomBytes(6).toString('hex')}`
    o.log(t("Загрузка BlockPilot на сервер ({0} файлов)…", files.length), 'upload')
    const sftp = await s.sftp()
    const dirs = new Set<string>([remote])
    for (const f of files) dirs.add(posix.join(remote, posix.dirname(f.rel)))
    for (const d of [...dirs].sort((a, b) => a.length - b.length)) await sftpCall<void>((cb) => sftp.mkdir(d, { mode: 0o700 }, (e) => cb(e && (e as { code?: number }).code !== 4 ? e : null)))
    for (const f of files) await sftpCall<void>((cb) => sftp.fastPut(f.local, posix.join(remote, f.rel), (e) => cb(e)))
    sftp.end()

    o.log(t("Установка (1–3 минуты)…"), 'files')
    let password: string | undefined
    let buf = ''
    const env = o.resetPassword ? 'BLOCKPILOT_RESET_PASSWORD=1 ' : ''
    const r = await s.exec(`${sudo}${env}bash ${shq(remote + '/install-linux.sh')}; code=$?; rm -rf ${shq(remote)}; exit $code`, (chunk) => {
      buf += chunk
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const step = /^BP_STEP (\w+)/.exec(line)?.[1] as VpsStep | undefined
        if (step) {
          o.log(
            { files: t("Копирование файлов…"), node: t("Установка Node.js (официальная сборка, проверка SHA-256)…"), service: t("Создание службы blockpilot…"), firewall: t("Открытие портов в файрволе сервера…") }[step as 'files'] ?? line,
            step
          )
          continue
        }
        const pw = /^BP_PASSWORD=(\S+)/.exec(line)
        if (pw) password = pw[1]
        else if (line.trim() && !/^BP_DONE/.test(line) && !/^Password: /.test(line)) o.log(line)
      }
    })
    if (r.code !== 0 || !/BP_DONE/.test(r.out)) throw new Error(explainInstallFailure(r.code, r.out))

    const port = Number(/BP_DONE port=(\d+)/.exec(r.out)?.[1] ?? 8080)
    // the panel is not exposed: panelUrl is its address on the server itself, reached through SSH
    const panelUrl = `http://127.0.0.1:${port}`
    const reachable = /BP_PANEL=up/.test(r.out)
    o.log(reachable ? t("Панель работает ✓ Она открывается только через SSH-туннель — кнопка «Открыть панель».") : t("⚠ Панель на сервере не запустилась. Журнал: journalctl -u blockpilot -n 50"), 'done')
    o.log(t("Проверка порта 25565 снаружи…"), 'done')
    const gamePortOpen = await checkGamePort(s, c.host.trim(), sudo)
    if (gamePortOpen === false) o.log(t("⚠ Порт 25565 закрыт снаружи: друзья не зайдут. Открой его в Oracle — шаг 4 «Открыть порты» (Security List → Ingress Rules)."))
    else if (gamePortOpen) o.log(t("Порт 25565 открыт снаружи ✓ Друзья смогут зайти."))
    return { panelUrl, password, reachable, gamePortOpen, os: os ? `${os[1]} ${os[2]}`.trim() : undefined, arch, memMB: mem || undefined }
  } finally {
    s.end()
  }
}

/** New random panel password (signs every browser out). */
export async function resetPanelPassword(c: VpsCredentials, pinned: string | undefined): Promise<string> {
  validateTarget(c)
  const s = await connect(c, pinned, () => undefined)
  try {
    const root = (await s.exec('id -u')).out.trim() === '0'
    const r = await s.exec(`${root ? '' : 'sudo '}/usr/local/bin/blockpilot-server --reset-password`)
    const pw = /New password: (\S+)/.exec(r.out)?.[1]
    if (!pw) throw new Error(t("Не удалось сменить пароль: {0}", r.out.trim().slice(-200) || r.code))
    return pw
  } finally {
    s.end()
  }
}

export interface PanelTunnel {
  /** http://127.0.0.1:<local port> on this computer. */
  url: string
  readonly closed: boolean
  close(): void
}

/**
 * Opens the panel through SSH: a local port on 127.0.0.1 whose connections are forwarded to the panel on the
 * server's own 127.0.0.1. Nothing on the server is exposed to the internet, and the traffic is encrypted by SSH.
 */
export async function openPanelTunnel(c: VpsCredentials, pinned: string | undefined, remotePort: number): Promise<PanelTunnel> {
  validateTarget(c)
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new Error(t("Неверный порт панели"))
  const s = await connect(c, pinned, () => undefined)
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((sock) => {
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
    sock.on('error', () => sock.destroy())
    s.forward(remotePort).then(
      (ch) => {
        ch.on('error', () => sock.destroy())
        sock.on('close', () => ch.close())
        sock.pipe(ch).pipe(sock)
      },
      () => sock.destroy()
    )
  })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    server.close()
    for (const sock of sockets) sock.destroy()
    s.end()
  }
  s.onClose(close)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  }).catch((e) => {
    close()
    throw e
  })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    get closed() {
      return closed
    },
    close
  }
}

/** The panel's port on the server from a saved panelUrl (older installs saved http://<public ip>:8080). */
export const panelPort = (panelUrl: string | undefined): number => Number(/:(\d+)\/?$/.exec(panelUrl ?? '')?.[1]) || 8080
