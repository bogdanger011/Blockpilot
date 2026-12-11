import { t } from './i18n'
// Schema for the graphical server.properties editor.

export type PropertyKind = 'boolean' | 'number' | 'string' | 'enum' | 'password'

export interface PropertyDef {
  key: string
  label: string
  description?: string
  kind: PropertyKind
  group: PropertyGroup
  options?: { value: string; label: string }[]
  min?: number
  max?: number
  default?: string
  /** Managed by BlockPilot when auto-RCON is enabled. */
  rcon?: boolean
}

export type PropertyGroup = 'general' | 'gameplay' | 'world' | 'players' | 'network' | 'performance' | 'rcon'

export const PROPERTY_GROUPS: { id: PropertyGroup; label: string }[] = [
  { id: 'general', label: t("Основное") },
  { id: 'gameplay', label: t("Геймплей") },
  { id: 'players', label: t("Игроки и доступ") },
  { id: 'world', label: t("Мир и генерация") },
  { id: 'network', label: t("Сеть") },
  { id: 'performance', label: t("Производительность") },
  { id: 'rcon', label: t("RCON и Query") }
]

const b = (key: string, label: string, group: PropertyGroup, def: string, description?: string): PropertyDef => ({
  key,
  label,
  group,
  kind: 'boolean',
  default: def,
  description
})
const n = (
  key: string,
  label: string,
  group: PropertyGroup,
  def: string,
  min?: number,
  max?: number,
  description?: string
): PropertyDef => ({ key, label, group, kind: 'number', default: def, min, max, description })
const s = (key: string, label: string, group: PropertyGroup, def: string, description?: string): PropertyDef => ({
  key,
  label,
  group,
  kind: 'string',
  default: def,
  description
})

export const PROPERTY_SCHEMA: PropertyDef[] = [
  s('motd', t("MOTD (описание сервера)"), 'general', 'A Minecraft Server', t("Текст в списке серверов. Цвета: \\u00A7a и т.п.")),
  n('max-players', t("Максимум игроков"), 'general', '20', 1, 10000),
  {
    key: 'difficulty',
    label: t("Сложность"),
    group: 'general',
    kind: 'enum',
    default: 'easy',
    options: [
      { value: 'peaceful', label: t("Мирная") },
      { value: 'easy', label: t("Лёгкая") },
      { value: 'normal', label: t("Нормальная") },
      { value: 'hard', label: t("Сложная") }
    ]
  },
  {
    key: 'gamemode',
    label: t("Режим игры по умолчанию"),
    group: 'general',
    kind: 'enum',
    default: 'survival',
    options: [
      { value: 'survival', label: t("Выживание") },
      { value: 'creative', label: t("Творческий") },
      { value: 'adventure', label: t("Приключение") },
      { value: 'spectator', label: t("Наблюдатель") }
    ]
  },
  b('hardcore', t("Хардкор"), 'general', 'false', t("После смерти игрок переходит в режим наблюдателя.")),
  b('pvp', 'PvP', 'gameplay', 'true', t("Разрешить игрокам наносить урон друг другу.")),
  b('force-gamemode', t("Принудительный режим игры"), 'gameplay', 'false', t("Ставить режим по умолчанию при каждом входе.")),
  b('allow-flight', t("Разрешить полёт"), 'gameplay', 'false', t("Не кикать за полёт (нужно для модов/плагинов с полётом).")),
  b('spawn-monsters', t("Спавн монстров"), 'gameplay', 'true'),
  b('spawn-animals', t("Спавн животных"), 'gameplay', 'true'),
  b('spawn-npcs', t("Спавн жителей"), 'gameplay', 'true'),
  b('allow-nether', t("Разрешить Незер"), 'gameplay', 'true'),
  b('enable-command-block', t("Командные блоки"), 'gameplay', 'false'),
  n('spawn-protection', t("Защита спавна (радиус)"), 'gameplay', '16', 0, 1000, t("0 — отключить.")),
  b('white-list', t("Белый список"), 'players', 'false', t("Пускать только игроков из whitelist.json.")),
  b('enforce-whitelist', t("Строгий белый список"), 'players', 'false', t("Кикать игроков не из списка после перезагрузки списка.")),
  b('online-mode', t("Online-mode (лицензия)"), 'players', 'true', t("Проверять аккаунты через Mojang. Отключайте только за прокси.")),
  b('enforce-secure-profile', t("Подписанный чат"), 'players', 'true'),
  n('op-permission-level', t("Уровень прав OP"), 'players', '4', 1, 4),
  n('player-idle-timeout', t("Кик за бездействие (мин)"), 'players', '0', 0, 10000, t("0 — никогда.")),
  b('hide-online-players', t("Скрывать список онлайна"), 'players', 'false'),
  s('level-name', t("Папка мира"), 'world', 'world'),
  s('level-seed', t("Сид мира"), 'world', ''),
  {
    key: 'level-type',
    label: t("Тип мира"),
    group: 'world',
    kind: 'enum',
    default: 'minecraft:normal',
    options: [
      { value: 'minecraft:normal', label: t("Обычный") },
      { value: 'minecraft:flat', label: t("Плоский") },
      { value: 'minecraft:large_biomes', label: t("Большие биомы") },
      { value: 'minecraft:amplified', label: t("Расширенный") },
      { value: 'minecraft:single_biome_surface', label: t("Один биом") }
    ]
  },
  b('generate-structures', t("Генерировать структуры"), 'world', 'true'),
  n('max-world-size', t("Макс. размер мира"), 'world', '29999984', 1, 29999984),
  s('server-ip', t("IP для привязки"), 'network', '', t("Оставьте пустым, чтобы слушать все интерфейсы.")),
  n('server-port', t("Порт сервера"), 'network', '25565', 1, 65535),
  n('network-compression-threshold', t("Порог сжатия"), 'network', '256', -1, 65535),
  b('prevent-proxy-connections', t("Блокировать VPN/прокси"), 'network', 'false'),
  n('rate-limit', t("Лимит пакетов"), 'network', '0', 0, 100000),
  n('view-distance', t("Дальность прорисовки"), 'performance', '10', 3, 32),
  n('simulation-distance', t("Дальность симуляции"), 'performance', '10', 3, 32),
  n('entity-broadcast-range-percentage', t("Дальность видимости сущностей (%)"), 'performance', '100', 10, 1000),
  n('max-tick-time', t("Watchdog (мс)"), 'performance', '60000', -1, 600000, t("-1 — отключить watchdog.")),
  b('sync-chunk-writes', t("Синхронная запись чанков"), 'performance', 'true'),
  b('use-native-transport', t("Нативный транспорт (Linux)"), 'performance', 'true'),
  b('enable-rcon', t("Включить RCON"), 'rcon', 'false', undefined),
  n('rcon.port', t("Порт RCON"), 'rcon', '25575', 1, 65535),
  { key: 'rcon.password', label: t("Пароль RCON"), group: 'rcon', kind: 'password', default: '' },
  b('broadcast-rcon-to-ops', t("Показывать RCON-команды операторам"), 'rcon', 'true'),
  b('broadcast-console-to-ops', t("Показывать консоль операторам"), 'rcon', 'true'),
  b('enable-query', t("Включить Query (GameSpy4)"), 'rcon', 'false'),
  n('query.port', t("Порт Query"), 'rcon', '25565', 1, 65535),
  b('enable-status', t("Отвечать на пинг списка серверов"), 'rcon', 'true')
]

for (const def of PROPERTY_SCHEMA) {
  if (def.key.startsWith('rcon.') || def.key === 'enable-rcon' || def.key === 'broadcast-rcon-to-ops') def.rcon = true
}

export const PROPERTY_KEYS = new Set(PROPERTY_SCHEMA.map((p) => p.key))
