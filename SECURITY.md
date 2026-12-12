# Security / Безопасность

## Reporting a vulnerability / Как сообщить об уязвимости

Please **do not** open a public issue for security problems. Use GitHub → Security → *Report a vulnerability* (private advisory) or write to the support contact of the official Telegram bot (`/paysupport`). We will answer within a few days.

Пожалуйста, **не** публикуйте уязвимости в открытых issue. Используйте приватный отчёт на GitHub (Security → *Report a vulnerability*) или напишите в поддержку через Telegram-бота (`/paysupport`).

## What the desktop app protects against / Что защищено в приложении

| Area | Protection |
|---|---|
| Renderer | `contextIsolation`, `sandbox`, no Node.js in the page, no `<webview>`, navigation and new windows blocked (links open in the system browser, http/https only), all browser permissions denied except clipboard write |
| IPC | Fixed whitelist of `namespace.method` calls; calls from any page other than the app's own bundle are rejected. Every call's arguments are checked at runtime against a schema (types, lengths, ranges, enums, nested objects; no newlines in console commands or `server.properties` values; unknown fields refused or dropped) before any handler runs — the same checks apply to the 24/7 web API |
| Binary | Electron Fuses: `RunAsNode` off, `NODE_OPTIONS` and `--inspect` off, embedded ASAR integrity validation, load app only from ASAR |
| Files | Every path is resolved against the server folder with `realpath` (no `..`, no symlink escapes); executables (`.exe`, `.bat`, `.ps1`, `.jar`, …) are never opened from the app |
| Archives | Own zip extraction: rejects `..`, absolute paths, drive letters and symlinks (zip-slip), duplicate names and writing through a symlinked folder already in the destination; caps entries, bytes per file and in total and the compression ratio (zip bombs), counting the bytes actually written; removes what it wrote when it fails; restore validates top-level entries |
| Downloads | HTTPS only; Mojang, Paper, Purpur, Forge, NeoForge, Adoptium (Java) and Modrinth files are checked against the checksums those services publish (SHA-1/SHA-256/MD5). The Fabric launcher is generated on the fly by meta.fabricmc.net and has no published checksum, so it relies on HTTPS only |
| Secrets | RCON passwords stay in `server.properties`; the device key is encrypted with the OS keychain/DPAPI (`safeStorage`) where available; bug reports replace the home folder with `~` |
| Crashes | An uncaught exception stops the servers (worlds saved) within a time limit and exits with an error code instead of running on in an unknown state; no new operations start while shutting down |
| Telegram | Commands and buttons are obeyed only from the Telegram user who linked the chat, never from other members of a linked group |
| Dependencies | `npm audit --omit=dev --audit-level=high` and CodeQL (`security-extended`) run in CI |

## 24/7 web panel / Панель 24/7

- Listens on **127.0.0.1 by default**. The VPS wizard opens it through an **SSH tunnel**; the installer opens only the game ports and closes the panel port older versions opened.
- On a network address it requires **HTTPS** (`--tls-cert`/`--tls-key`, checked at start: readable, matching key, not expired) or an explicit `--allow-http` (home LAN only); otherwise it refuses to start.
- Behind a reverse proxy (`--trust-proxy`) `X-Forwarded-For`/`-Proto` are believed only from 127.0.0.1; the `Secure` cookie flag and HSTS follow the real HTTPS state.
- One owner password (scrypt), random session tokens stored as SHA-256, login rate limit per IP and globally, CSRF header + `Origin` check, strict CSP.

## Cloud licensing / Облачные лимиты (official builds only)

- Each installation has its own **Ed25519 key**. Every request is signed (method, path, install id, timestamp, nonce, body hash). Requests older than ±5 minutes or with a reused nonce are rejected.
- Limits and bans arrive as **tokens signed by the server**. The app checks them with the public key embedded at build time, so editing local files cannot raise the limit or lift a ban. Expired tokens (7 days) fall back to the free limit. Moving the system clock back is detected.
- A ban is **sticky**: once the app has seen it, deleting the cached token does not lift it.
- Server: request body limit (64 KB), rate limits per IP, idempotent payment handling, Telegram pre-checkout validation (pack, price, currency, user, ban, accepted terms).
- Admin panel: password compared in constant time, 5 attempts per IP, `HttpOnly` + `SameSite=Strict` HMAC session cookie (12 h, `Secure` over HTTPS), CSRF header + `Origin` check on every change, strict CSP, all user data rendered as text, audit log of every admin action.

## Honest limitations / Честно об ограничениях

- BlockPilot is **open source (MIT)**. Anyone can build their own copy without the cloud, and such a copy has no limits. The protections above make it hard to tamper with *official* builds. They do not make that impossible: a determined attacker who patches and re-signs the binary can still do it.
- Builds are not code-signed yet, so Windows SmartScreen shows "Unknown publisher". A code-signing certificate makes swapped installers detectable.
- Player geolocation (optional) sends public player IPs to ip-api.com over plain HTTP, because the free tier does not offer HTTPS. It can be turned off in Settings.

- BlockPilot распространяется по лицензии **MIT**: любой может собрать копию без облака и без лимитов. Защита усложняет взлом *официальных* сборок, но не делает его невозможным.
- Сборки пока без цифровой подписи, поэтому Windows показывает «Неизвестный издатель».
- Геолокация игроков (можно выключить в настройках) отправляет публичные IP в ip-api.com по HTTP: бесплатный тариф сервиса не поддерживает HTTPS.
