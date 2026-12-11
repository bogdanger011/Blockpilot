// Inventory inspector built from playerdata NBT: hotbar, main inventory, armor, offhand, ender chest + raw NBT tree.
import { createContext, useContext, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Sparkles, Trash2, Copy } from 'lucide-react'
import { clsx } from 'clsx'
import type { InventoryItem, PlayerInventory } from '@shared/types'
import { prettyItemName } from '@shared/minecraft'
import { Button } from '../components/ui'
import { api } from '../api'

/** Item id → texture (data: URL). Missing entries fall back to the colored letters. */
const IconsContext = createContext<Record<string, string | null>>({})
import { t } from '@shared/i18n'

const MATERIAL_COLORS: [RegExp, string][] = [
  [/netherite/, '#4a4048'],
  [/diamond/, '#2fc7c2'],
  [/emerald/, '#21a85a'],
  [/gold|golden/, '#d6a41c'],
  [/iron|chain/, '#a7adb5'],
  [/copper/, '#c06d42'],
  [/stone|cobble|andesite|diorite|granite|deepslate/, '#7b7f85'],
  [/oak|spruce|birch|jungle|acacia|wood|log|plank|stick|bow|crossbow|chest|crafting/, '#9a6a3c'],
  [/leather/, '#8a5530'],
  [/redstone|tnt/, '#c42b2b'],
  [/lapis/, '#2b56c4'],
  [/ender|elytra|shulker|purpur|chorus/, '#9466c7'],
  [/apple|beef|pork|bread|carrot|potato|chicken|mutton|cod|salmon|cookie|cake|stew/, '#c96f3c'],
  [/torch|lantern|glowstone|blaze/, '#e8b23a'],
  [/water|ice|snow|prismarine/, '#4fa3e0'],
  [/lava|fire|magma/, '#e8622a'],
  [/totem/, '#e6c34a'],
  [/dirt|grass|mud|clay/, '#7f5a3a'],
  [/sand/, '#d9c88a'],
  [/obsidian|crying/, '#3a2a55'],
  [/book|paper|map/, '#d9d1b8'],
  [/arrow|feather/, '#c9c3b5'],
  [/potion|bottle/, '#d96fd1']
]

function itemColor(id: string): string {
  const name = id.replace(/^minecraft:/, '')
  return MATERIAL_COLORS.find(([re]) => re.test(name))?.[1] ?? '#5f6b7a'
}

function abbreviation(id: string): string {
  const words = id.replace(/^minecraft:/, '').split('_')
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0].slice(0, 2)).toUpperCase()
}

function tooltip(item: InventoryItem): string {
  const lines = [`${item.customName ? `«${item.customName}» ` : ''}${prettyItemName(item.id)} ×${item.count}`, item.id]
  if (item.damage) lines.push(t("Износ: {0}", item.damage))
  for (const e of item.enchantments ?? []) lines.push(`✦ ${prettyItemName(e.id)} ${e.level}`)
  return lines.join('\n')
}

function Slot({ item, selected, onClick, label }: { item?: InventoryItem; selected?: boolean; onClick?: () => void; label?: string }) {
  const color = item ? itemColor(item.id) : undefined
  const icons = useContext(IconsContext)
  const icon = item ? icons[item.id.includes(':') ? item.id : `minecraft:${item.id}`] : undefined
  return (
    <button
      type="button"
      onClick={onClick}
      title={item ? tooltip(item) : label}
      className={clsx(
        'slot-bg relative flex aspect-square w-full items-center justify-center rounded-md border transition-all',
        selected ? 'border-brand ring-2 ring-brand/30' : 'border-[#2b303a] hover:border-[#454c59]',
        !item && 'cursor-default'
      )}
    >
      {item ? (
        <>
          {icon ? (
            // animated textures are vertical strips: show the first frame, keep pixels sharp
            <span
              className={clsx('size-[74%] bg-no-repeat [image-rendering:pixelated]', item.enchantments?.length && 'drop-shadow-[0_0_3px_rgba(167,139,250,0.9)]')}
              style={{ backgroundImage: `url(${icon})`, backgroundSize: '100% auto', backgroundPosition: 'top' }}
            />
          ) : (
            <span
              className={clsx('flex size-[62%] items-center justify-center rounded-[5px] text-[10px] font-black text-white/95 shadow-inner', item.enchantments?.length && 'ring-2 ring-violet/70')}
              style={{ background: `linear-gradient(135deg, ${color}, ${color}bb)` }}
            >
              {abbreviation(item.id)}
            </span>
          )}
          {item.count > 1 && <span className="absolute right-0.5 bottom-0 text-[10.5px] font-bold text-white [text-shadow:1px_1px_0_#000]">{item.count}</span>}
          {item.enchantments?.length ? <Sparkles className="absolute top-0.5 right-0.5 size-2.5 text-violet" /> : null}
        </>
      ) : (
        label && <span className="text-[9px] text-ink-3/60">{label}</span>
      )}
    </button>
  )
}

function NbtNode({ name, value, depth }: { name: string; value: unknown; depth: number }) {
  const [open, setOpen] = useState(depth < 1)
  const isObj = value !== null && typeof value === 'object'
  if (!isObj) {
    return (
      <div className="flex gap-1.5 py-[1px] pl-4">
        <span className="text-[#93c5fd]">{name}:</span>
        <span className={typeof value === 'string' ? 'text-[#86efac]' : 'text-[#fcd34d]'}>{typeof value === 'string' ? `"${value}"` : String(value)}</span>
      </div>
    )
  }
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value as Record<string, unknown>)
  return (
    <div>
      <button className="flex items-center gap-1 py-[1px] text-left hover:text-ink" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        <span className="text-[#93c5fd]">{name}</span>
        <span className="text-ink-3">
          {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}
        </span>
      </button>
      {open && (
        <div className="ml-1.5 border-l border-line pl-2">
          {entries.slice(0, 300).map(([k, v]) => (
            <NbtNode key={k} name={k} value={v} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  )
}

export function InventoryView({
  serverId,
  inv,
  onClearItem,
  onGiveCopy
}: {
  serverId: string
  inv: PlayerInventory
  onClearItem: (item: InventoryItem) => void
  onGiveCopy: (item: InventoryItem) => void
}) {
  const [icons, setIcons] = useState<Record<string, string | null>>({})
  useEffect(() => {
    const ids = [...inv.inventory, ...inv.enderChest, inv.armor.head, inv.armor.chest, inv.armor.legs, inv.armor.feet, inv.offhand]
      .filter((i): i is InventoryItem => !!i)
      .map((i) => (i.id.includes(':') ? i.id : `minecraft:${i.id}`))
    if (!ids.length) return
    let alive = true
    // the first call downloads the textures of this Minecraft version once (a few seconds)
    api.players.itemIcons(serverId, ids).then((r) => alive && setIcons(r), () => undefined)
    return () => {
      alive = false
    }
  }, [serverId, inv])
  const [sel, setSel] = useState<InventoryItem | null>(null)
  const [showEnder, setShowEnder] = useState(false)
  const [showNbt, setShowNbt] = useState(false)
  const bySlot = new Map(inv.inventory.map((i) => [i.slot, i]))
  const ender = new Map(inv.enderChest.map((i) => [i.slot, i]))
  const pick = (i?: InventoryItem) => i && setSel(sel === i ? null : i)

  return (
    <IconsContext.Provider value={icons}>
    <div className="space-y-3">
      <div className="flex gap-3">
        <div className="grid w-12 shrink-0 grid-rows-5 gap-1">
          <Slot item={inv.armor.head} label={t("Шлем")} onClick={() => pick(inv.armor.head)} selected={sel === inv.armor.head && !!sel} />
          <Slot item={inv.armor.chest} label={t("Нагр.")} onClick={() => pick(inv.armor.chest)} selected={sel === inv.armor.chest && !!sel} />
          <Slot item={inv.armor.legs} label={t("Пон.")} onClick={() => pick(inv.armor.legs)} selected={sel === inv.armor.legs && !!sel} />
          <Slot item={inv.armor.feet} label={t("Бот.")} onClick={() => pick(inv.armor.feet)} selected={sel === inv.armor.feet && !!sel} />
          <Slot item={inv.offhand} label={t("Л.рука")} onClick={() => pick(inv.offhand)} selected={sel === inv.offhand && !!sel} />
        </div>
        <div className="flex-1 space-y-1.5">
          <div className="grid grid-cols-9 gap-1">
            {Array.from({ length: 27 }, (_, i) => i + 9).map((slot) => (
              <Slot key={slot} item={bySlot.get(slot)} onClick={() => pick(bySlot.get(slot))} selected={!!sel && sel === bySlot.get(slot)} />
            ))}
          </div>
          <div className="grid grid-cols-9 gap-1 border-t border-line-soft pt-1.5">
            {Array.from({ length: 9 }, (_, i) => i).map((slot) => (
              <div key={slot} className={clsx('rounded-md', inv.selectedSlot === slot && 'ring-1 ring-white/40')}>
                <Slot item={bySlot.get(slot)} onClick={() => pick(bySlot.get(slot))} selected={!!sel && sel === bySlot.get(slot)} />
              </div>
            ))}
          </div>
        </div>
      </div>

      {sel && (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-[#171a20] p-2.5 animate-fade-in">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] font-semibold">
              {sel.customName ? `«${sel.customName}» — ` : ''}
              {prettyItemName(sel.id)} ×{sel.count}
            </div>
            <div className="truncate text-[11px] text-ink-3">
              {sel.id}
              {sel.damage ? t(" · износ {0}", sel.damage) : ''}
              {sel.enchantments?.length ? ` · ${sel.enchantments.map((e) => `${prettyItemName(e.id)} ${e.level}`).join(', ')}` : ''}
            </div>
          </div>
          <Button size="sm" icon={<Copy className="size-3.5" />} onClick={() => onGiveCopy(sel)}>
            {t("Выдать копию")}
          </Button>
          <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => onClearItem(sel)}>
            {t("Забрать")}
          </Button>
        </div>
      )}

      <button className="flex items-center gap-1.5 text-[12px] text-ink-2 hover:text-ink" onClick={() => setShowEnder(!showEnder)}>
        {showEnder ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {t("Эндер-сундук (")}{inv.enderChest.length})
      </button>
      {showEnder && (
        <div className="grid grid-cols-9 gap-1">
          {Array.from({ length: 27 }, (_, i) => i).map((slot) => (
            <Slot key={slot} item={ender.get(slot)} onClick={() => pick(ender.get(slot))} selected={!!sel && sel === ender.get(slot)} />
          ))}
        </div>
      )}

      <button className="flex items-center gap-1.5 text-[12px] text-ink-2 hover:text-ink" onClick={() => setShowNbt(!showNbt)}>
        {showNbt ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {t("NBT-инспектор (playerdata)")}
      </button>
      {showNbt && inv.nbt != null && (
        <div className="console-text max-h-72 overflow-auto rounded-lg border border-line bg-[#0f1114] p-2 text-[11.5px]">
          <NbtNode name="root" value={inv.nbt} depth={0} />
        </div>
      )}
    </div>
    </IconsContext.Provider>
  )
}
