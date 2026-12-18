// Ready-made plugin servers: one click gives a configured Paper server. Plugins come from Modrinth
// (the right file for the chosen Minecraft version), the settings go into server.properties.
import { t } from './i18n'

export type ServerTemplateId = 'smp' | 'anarchy' | 'skyblock' | 'hardcore'

export interface ServerTemplate {
  id: ServerTemplateId
  title: () => string
  description: () => string
  /** Modrinth project slugs; `addonOf` puts the jar in that plugin's addons/ folder (BentoBox). */
  plugins: { id: string; name: string; addonOf?: string }[]
  properties: Record<string, string>
}

export const SERVER_TEMPLATES: ServerTemplate[] = [
  {
    id: 'smp',
    title: () => t("SMP для друзей"),
    description: () => t("Дома и телепорты, права для админов, откат гриферства, красивый список игроков"),
    plugins: [
      { id: 'essentialsx', name: 'EssentialsX' },
      { id: 'luckperms', name: 'LuckPerms' },
      { id: 'coreprotect', name: 'CoreProtect' },
      { id: 'tab-was-taken', name: 'TAB' }
    ],
    properties: { difficulty: 'normal', pvp: 'true', 'spawn-protection': '16' }
  },
  {
    id: 'anarchy',
    title: () => t("Анархия"),
    description: () => t("Без правил: PvP, жёсткая сложность, никакой защиты спавна"),
    plugins: [],
    properties: { difficulty: 'hard', pvp: 'true', 'spawn-protection': '0', 'max-players': '50', motd: 'Anarchy' }
  },
  {
    id: 'skyblock',
    title: () => t("SkyBlock"),
    description: () => t("Свой остров в пустоте у каждого игрока: /island"),
    plugins: [
      { id: 'bentobox', name: 'BentoBox' },
      { id: 'bskyblock', name: 'BSkyBlock', addonOf: 'BentoBox' }
    ],
    properties: { difficulty: 'normal', 'spawn-protection': '0', 'allow-nether': 'true' }
  },
  {
    id: 'hardcore',
    title: () => t("Хардкор"),
    description: () => t("Одна жизнь, жёсткая сложность. Умер — смотришь за остальными"),
    plugins: [{ id: 'coreprotect', name: 'CoreProtect' }],
    properties: { hardcore: 'true', difficulty: 'hard', pvp: 'true' }
  }
]

export function serverTemplate(id: string | undefined): ServerTemplate | undefined {
  return SERVER_TEMPLATES.find((x) => x.id === id)
}
