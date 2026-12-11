// Entry point: `node dist/index.js` (reads configuration from environment variables / .env).
import { existsSync, readFileSync } from 'node:fs'
import { createCloud } from './main'

// minimal .env loader (no dependency)
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

createCloud()
  .then((cloud) => {
    console.log(`BlockPilot Cloud listening on ${cloud.cfg.host}:${cloud.cfg.port} (public URL ${cloud.cfg.publicUrl})`)
    console.log(`Admin panel: ${cloud.cfg.publicUrl}/admin`)
    console.log(`Telegram bot: ${cloud.cfg.botToken ? '@' + cloud.cfg.botUsername : 'disabled (BOT_TOKEN not set)'}`)
    console.log(`Server public key (put into the app build as MAIN_VITE_CLOUD_PUBLIC_KEY):\n${cloud.svc.keys.publicKey}`)
    const stop = () => void cloud.close().then(() => process.exit(0))
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  })
  .catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
