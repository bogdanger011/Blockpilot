#!/usr/bin/env bash
# BlockPilot 24/7 — installs (or updates) the web panel as a service on Ubuntu/Debian: a VPS such as
# Oracle Cloud Free Tier, or an old laptop. Usage, from the unpacked BlockPilot-Server folder:
#   sudo bash install-linux.sh
# The desktop app runs this same script over SSH from its "Server 24/7" wizard.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP=/opt/blockpilot
DATA=/var/lib/blockpilot
PORT="${BLOCKPILOT_PORT:-8080}"
# The admin panel is not exposed to the internet: it listens on 127.0.0.1 and is opened through an SSH
# tunnel (the desktop app does this itself) or an HTTPS reverse proxy. A home laptop can opt into the
# LAN with BLOCKPILOT_HOST=0.0.0.0 BLOCKPILOT_ALLOW_HTTP=1.
BIND="${BLOCKPILOT_HOST:-127.0.0.1}"
ALLOW_HTTP="${BLOCKPILOT_ALLOW_HTTP:-0}"
[[ "$BIND" =~ ^[0-9a-fA-F.:]+$ ]] || { echo "BLOCKPILOT_HOST must be an IP address"; exit 1; }
[[ "$PORT" =~ ^[0-9]{1,5}$ ]] || { echo "BLOCKPILOT_PORT must be a number"; exit 1; }
[ "$ALLOW_HTTP" = 1 ] || ALLOW_HTTP=0
NODE_LINE=22

if [ "$(id -u)" -ne 0 ]; then echo "Run as root: sudo bash install-linux.sh"; exit 1; fi
if [ ! -f "$HERE/blockpilot-server.cjs" ] || [ ! -d "$HERE/renderer" ]; then
  echo "blockpilot-server.cjs / renderer not found next to this script"; exit 1
fi
echo "BP_STEP files"

# ---- Node.js 20+: the system one if it is new enough, otherwise the official build in $APP/node
node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
NODE_BIN=""
if command -v node >/dev/null 2>&1 && [ "$(node_major "$(command -v node)")" -ge 20 ]; then
  NODE_BIN="$(command -v node)"
elif [ -x "$APP/node/bin/node" ] && [ "$(node_major "$APP/node/bin/node")" -ge 20 ]; then
  NODE_BIN="$APP/node/bin/node"
else
  echo "BP_STEP node"
  case "$(uname -m)" in
    x86_64|amd64) NARCH=x64 ;;
    aarch64|arm64) NARCH=arm64 ;;
    *) echo "Unsupported CPU: $(uname -m)"; exit 1 ;;
  esac
  # a fresh VM runs its own updates for the first minutes: wait for the package lock instead of failing
  if ! command -v curl >/dev/null 2>&1 || ! command -v xz >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
      apt-get -o DPkg::Lock::Timeout=300 update -qq >/dev/null
      apt-get -o DPkg::Lock::Timeout=300 install -y -qq curl xz-utils >/dev/null
    elif command -v dnf >/dev/null 2>&1; then
      dnf install -y -q curl xz >/dev/null
    fi
  fi
  BASE="https://nodejs.org/dist/latest-v${NODE_LINE}.x"
  TMP="$(mktemp -d)"
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  FILE="$(grep -o "node-v[0-9.]*-linux-${NARCH}\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)"
  [ -n "$FILE" ] || { echo "Node.js build for linux-$NARCH not found"; exit 1; }
  echo "Downloading $FILE…"
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c - >/dev/null) || { echo "Node.js checksum mismatch"; exit 1; }
  rm -rf "$APP/node" && mkdir -p "$APP/node"
  tar -xJf "$TMP/$FILE" -C "$APP/node" --strip-components=1
  rm -rf "$TMP"
  NODE_BIN="$APP/node/bin/node"
fi
echo "Node.js $("$NODE_BIN" -v) ($NODE_BIN)"

# ---- files, user, service
echo "BP_STEP service"
id blockpilot >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin blockpilot
mkdir -p "$APP" "$DATA/servers"
rm -rf "$APP/renderer"
cp "$HERE/blockpilot-server.cjs" "$APP/"
cp -r "$HERE/renderer" "$APP/"
[ -f "$HERE/README.md" ] && cp "$HERE/README.md" "$APP/"
chown -R blockpilot:blockpilot "$DATA"
chmod 700 "$DATA"

# `sudo blockpilot-server --reset-password` etc. — runs the panel's CLI as the service user
cat > /usr/local/bin/blockpilot-server <<WRAP
#!/bin/sh
exec sudo -u blockpilot env BLOCKPILOT_DATA=$DATA BLOCKPILOT_SERVERS=$DATA/servers BLOCKPILOT_PORT=$PORT BLOCKPILOT_HOST=$BIND BLOCKPILOT_ALLOW_HTTP=$ALLOW_HTTP "$NODE_BIN" "$APP/blockpilot-server.cjs" "\$@"
WRAP
chmod 755 /usr/local/bin/blockpilot-server

# A new password on a first install, or when the app asks (it has none saved: a first install that failed
# halfway left accounts on the server but no password in the app).
FIRST=0
[ -f "$DATA/web-auth.json" ] || FIRST=1
[ "${BLOCKPILOT_RESET_PASSWORD:-0}" = 1 ] && FIRST=1
if [ "$FIRST" = 1 ]; then
  PASS="$(/usr/local/bin/blockpilot-server --reset-password | sed -n 's/^New password: //p')"
fi

sed -e "s#BLOCKPILOT_PORT=8080#BLOCKPILOT_PORT=$PORT#" -e "s#BLOCKPILOT_HOST=127.0.0.1#BLOCKPILOT_HOST=$BIND\nEnvironment=BLOCKPILOT_ALLOW_HTTP=$ALLOW_HTTP#" \
  -e "s#^ExecStart=.*#ExecStart=$NODE_BIN $APP/blockpilot-server.cjs#" \
  "$HERE/blockpilot.service" > /etc/systemd/system/blockpilot.service
systemctl daemon-reload
systemctl enable blockpilot >/dev/null 2>&1
systemctl restart blockpilot

# ---- firewall: ufw if active; Oracle Cloud Ubuntu images reject everything but SSH in iptables.
# Only the game ports are opened. Older versions also opened the panel port: that rule is removed.
echo "BP_STEP firewall"
if command -v iptables >/dev/null 2>&1 && iptables -S INPUT 2>/dev/null | grep -q -- "-j REJECT"; then
  while iptables -C INPUT -m state --state NEW -p tcp --dport "$PORT" -j ACCEPT 2>/dev/null; do
    iptables -D INPUT -m state --state NEW -p tcp --dport "$PORT" -j ACCEPT
  done
  for rule in "-p tcp --dport 25565" "-p tcp --dport 19132" "-p udp --dport 19132"; do
    # shellcheck disable=SC2086
    iptables -C INPUT -m state --state NEW $rule -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -m state --state NEW $rule -j ACCEPT
  done
  command -v netfilter-persistent >/dev/null 2>&1 && netfilter-persistent save >/dev/null 2>&1 || true
  echo "iptables: opened 25565 (Java), 19132 (Bedrock); the panel port $PORT stays closed"
fi
# Oracle Linux and other RHEL-like images: firewalld
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  firewall-cmd --permanent --remove-port="$PORT"/tcp >/dev/null 2>&1 || true
  firewall-cmd --permanent --add-port=25565/tcp --add-port=19132/tcp --add-port=19132/udp >/dev/null
  firewall-cmd --reload >/dev/null
  echo "firewalld: opened 25565 (Java), 19132 (Bedrock); the panel port $PORT stays closed"
fi
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw delete allow "$PORT"/tcp >/dev/null 2>&1 || true
  ufw allow 25565/tcp >/dev/null && ufw allow 19132 >/dev/null
  echo "ufw: opened 25565 (Java), 19132 (Bedrock); the panel port $PORT stays closed"
fi

# ---- wait for the panel
PANEL=down
for _ in $(seq 1 30); do
  if (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null; then PANEL=up; break; fi
  sleep 1
done
[ "$PANEL" = up ] || { echo "The panel did not start. Logs: journalctl -u blockpilot -n 50"; }

echo
echo "BlockPilot 24/7 is running. The panel listens on $BIND:$PORT."
if [ "$BIND" = 127.0.0.1 ]; then
  echo "Open it from your computer through SSH (the BlockPilot app does this with «Open panel»):"
  echo "  ssh -L $PORT:127.0.0.1:$PORT $(logname 2>/dev/null || echo user)@$(hostname -I | awk '{print $1}')   then http://localhost:$PORT"
fi
if [ "$FIRST" = 1 ] && [ -n "${PASS:-}" ]; then
  echo "Password: $PASS"
  echo "BP_PASSWORD=$PASS"
fi
echo "New password: sudo blockpilot-server --reset-password    Logs: journalctl -u blockpilot -f    Stop: systemctl stop blockpilot"
echo "BP_PANEL=$PANEL"
echo "BP_DONE port=$PORT"
