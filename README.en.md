# BlockPilot

> NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

A desktop app (Windows / macOS / Linux) to run and manage Minecraft servers on your own computer. Free and open source (MIT).

![Dashboard](docs/dashboard-en.png)

## Highlights

- **One-click servers.** Pick a core (Paper, Fabric, Forge, NeoForge, Vanilla, Purpur) and any version (Vanilla 1.2.5 → 26.x, snapshots). Java 8/17/21/25 is chosen or **downloaded automatically** (Eclipse Temurin), Forge/NeoForge installers run by themselves, and the server starts.
- **Let friends join.** Router port opened via **UPnP**, Windows firewall rule, NAT detection (public IP / **CGNAT** / double NAT / VPN), a check from the internet, and honest alternatives when port forwarding is impossible (playit.gg, Radmin VPN / ZeroTier, public IP from the ISP).
- **Control.** START / STOP / FORCE STOP, live console with filters, CPU/RAM/TPS/MSPT charts, auto-restart after crashes.
- **Players.** IP + country, UUID, ping (with spark), HP, food, XP, gamemode, coordinates, AFK, statistics, inventory/ender chest/NBT inspector, kick/ban/teleport/give/OP…
- **Mods & plugins.** Metadata from jars, enable/disable, drag & drop install, Modrinth search with dependencies, update all by SHA-1.
- **Backups.** Auto (every 15 min, keep last 5, FIFO) and manual (unlimited, never rotated), hot backups with `save-off/save-all flush/save-on`, safe restore.
- **More.** Graphical `server.properties` editor, file manager with editor, admin panel (gamerules, whitelist, ops, bans), auto-update, bug report button.

**Languages:** English and Russian. The language follows the system by default and can be switched in ⚙ Settings → “Язык / Language”.

## Build from source

```bash
npm install
npm run dev          # run in development
npm run dist:win     # installer → release/BlockPilot-Setup-x.y.z.exe
npm test             # unit tests
```

Real-server end-to-end tests (need Java 21 and internet):

```bash
CC_REAL_SERVER=1 CC_TEST_DIR=/tmp/bp npx vitest run tests/realserver.test.ts
CC_REAL_INSTALLS=1 CC_TEST_DIR=/tmp/bp2 npx vitest run tests/installs.test.ts
```

## New in 1.2

- **One-click tunnel.** playit.gg: confirm the link in the browser and the agent and tunnel set themselves up. Friends get an address without port forwarding, even behind CGNAT.
- **Sleep & wake.** An empty server goes to sleep. Friends see “💤 Server is asleep” in their server list, and the first join wakes it up (so does `/run` in Telegram).
- **Bedrock in one click.** Geyser + Floodgate let friends on phones and Windows 10/11 play with Java players.
- **Move worlds.** Upload a singleplayer world from any launcher in one click, and take the server world back into singleplayer or as a `.zip`.
- **Free 24/7 server wizard.** A button at the bottom left walks you through a free Oracle Cloud server (sign-up, VM, ports), then BlockPilot installs itself on it over SSH and shows the panel link and password.
- **24/7 mode.** Run BlockPilot on a VPS or an old laptop without a screen and control it from a browser (password login). Servers come back after a reboot. See [deploy/24-7/README.md](deploy/24-7/README.md).

## New in 1.1

- **Mod doctor.** Before a modded server starts, BlockPilot checks every mod, including nested libraries. It reports missing dependencies, mods made for another Minecraft version, duplicates and conflicts. “Fix all” downloads what is missing from Modrinth. If the server still crashes, you see why in plain words, with a “Fix and start” button.
- **Modpacks in one click.** Pick a pack from the Modrinth catalog or open a `.mrpack`. Core, loader version, Java and RAM are chosen automatically, and client-only mods stay off the server.
- **Pack for a friend.** BlockPilot builds a `.mrpack` with the server's mods. Your friend imports it into Modrinth App and joins with no “Incompatible mods” errors.
- **playit.gg tunnel (beta)** for CGNAT. **Telegram notifications** through your own bot, plus remote `/status`, `/run`, `/stop`. **Daily restart schedule.** **Tools:** spark, Chunky, BlueMap, Nether/End reset. **Backup copy** to a cloud folder.

See [CHANGELOG.md](CHANGELOG.md).

## Cloud: server limits, bans and Telegram Stars (for the owner)

Official builds connect to **BlockPilot Cloud** (the `server/` folder, Node.js 22.13+, no runtime dependencies):

- a free plan (2 servers by default) plus extra server slots sold for **⭐ Telegram Stars** in your bot, shared by all installations linked to the same Telegram account;
- an **admin panel** at `https://your-domain/admin`: every installation (OS, version, language, server count, limit, Telegram, last seen) and payment, bans with a reason, bonus slots, Stars refunds, an audit log.

Deployment guide (VPS, Docker or systemd, Caddy, @BotFather, `.env`, embedding the public key): [docs/CLOUD.md](docs/CLOUD.md) (in Russian). A build without the `MAIN_VITE_CLOUD_*` variables (`npm run dev`, forks) runs without the cloud: no limits, nothing is sent.

**Privacy.** Official builds show a consent screen on first launch. Sent: a random installation ID, app version, OS, system language, number of servers, and Telegram ID/@username only if the user links Telegram. Never sent: worlds, files, logs, server settings, player names/IPs, RCON passwords. The user's IP is not stored.

**Security.** See [SECURITY.md](SECURITY.md) for the protections (Electron Fuses, ASAR integrity, sandboxed renderer, safe unzip, HTTPS + checksums, signed cloud tokens) and how to report a vulnerability.

## Translations

UI strings are written in Russian as `t("…")` and translated in `src/shared/i18n.en.ts`. `npm run i18n:check` (also run in CI) lists untranslated strings.

## Releasing

Set `publish.owner` in `electron-builder.yml`, add the repository variables `BLOCKPILOT_CLOUD_URL`, `BLOCKPILOT_CLOUD_PUBLIC_KEY`, `BLOCKPILOT_TELEGRAM_BOT` (optional: without them the release has no cloud), bump `version` in `package.json`, push a tag `vX.Y.Z`. The `release.yml` workflow builds installers for all platforms and attaches them to a GitHub Release; installed apps update themselves.

## License

MIT. Minecraft is a trademark of Mojang Synergies AB.
