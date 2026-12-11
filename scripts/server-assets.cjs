// Copies the 24/7 install files next to the server bundle (out/server), which the desktop app ships
// as resources/server247 for its "Server 24/7" wizard and scripts/pack-server.cjs zips for releases.
const { cpSync, chmodSync } = require('node:fs')
const { join } = require('node:path')
const root = join(__dirname, '..')
for (const f of ['install-linux.sh', 'blockpilot.service', 'start-windows.cmd', 'README.md']) cpSync(join(root, 'deploy', '24-7', f), join(root, 'out', 'server', f))
try {
  chmodSync(join(root, 'out', 'server', 'install-linux.sh'), 0o755)
} catch {
  /* Windows */
}
