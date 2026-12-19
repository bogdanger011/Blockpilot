/// <reference types="vite/client" />
// Build-time configuration for official releases (set in CI or a .env file next to package.json).
interface ImportMetaEnv {
  /** BlockPilot Cloud base URL, e.g. https://cloud.example.com — empty = no cloud (free tier, no subscription). */
  readonly MAIN_VITE_CLOUD_URL?: string
  /** CurseForge API key of the official builds (a repository secret); a key the user enters wins. */
  readonly MAIN_VITE_CURSEFORGE_KEY?: string
  /** Google OAuth client of the official builds ("Desktop app" type), for backups to Google Drive. */
  readonly MAIN_VITE_GOOGLE_CLIENT_ID?: string
  /** Its client secret (Google does not treat a desktop client's secret as secret, but it stays out of git). */
  readonly MAIN_VITE_GOOGLE_CLIENT_SECRET?: string
  /** Cloud server public key (base64), printed by the server on start. */
  readonly MAIN_VITE_CLOUD_PUBLIC_KEY?: string
  /** Telegram bot username without @ (for "increase limit" links). */
  readonly MAIN_VITE_TELEGRAM_BOT?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
