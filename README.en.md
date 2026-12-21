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

**[Website](https://bogdanger011.github.io/Blockpilot/)** · **[Download](https://github.com/bogdanger011/Blockpilot/releases/latest)** · **[Telegram bot](https://t.me/BlockkPilotBot)**

## Install

1. Download the installer for your system from the **[latest release](https://github.com/bogdanger011/Blockpilot/releases/latest)**: `BlockPilot-Setup-x.y.z.exe` (Windows 10/11), `…-mac-arm64.dmg` (Apple Silicon) or `…-mac-x64.dmg` (Intel), `….AppImage` (Linux).
2. If Windows shows “Windows protected your PC”, click **More info → Run anyway**. This is the usual warning for apps without a paid code-signing certificate.
3. No need to install Java: BlockPilot picks or downloads the right version itself. Updates install themselves.

**Price:** every feature is free, with up to 3 servers. More servers cost ⭐ Telegram Stars in [@BlockkPilotBot](https://t.me/BlockkPilotBot), or invite friends: +1 server for every two.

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

## Privacy

Official builds show a consent screen on first launch. Sent: a random installation ID, app version, OS, system language, number of servers, and Telegram ID/@username only if you link Telegram. Never sent: worlds, files, logs, server settings, player names/IPs, RCON passwords. Your IP is not stored.

## Code signing policy

Installers are not signed yet. Who releases BlockPilot and how it is built: [Code signing policy](https://bogdanger011.github.io/Blockpilot/code-signing.html).

## For developers

Building from source, architecture, tests, the cloud server and releasing: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (in Russian; quick start: `npm install`, `npm run dev`, `npm test`). Security and reporting vulnerabilities: [SECURITY.md](SECURITY.md).

## License

MIT. Minecraft is a trademark of Mojang Synergies AB.
