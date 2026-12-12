// Home routers popular with our players: how to recognise them and where UPnP / port forwarding live.
// Detection uses the UPnP description (manufacturer, model) or the router's login page; the guides are
// short on purpose — menu names differ between firmware versions, so they say "usually".
import { t } from './i18n'

export type RouterVendor =
  | 'keenetic'
  | 'tplink'
  | 'asus'
  | 'xiaomi'
  | 'huawei'
  | 'huawei-ont'
  | 'zte'
  | 'dlink'
  | 'tenda'
  | 'mercusys'
  | 'netis'
  | 'mikrotik'
  | 'sagemcom'
  | 'netgear'
  | 'fritz'
  | 'linksys'

const PATTERNS: [RouterVendor, RegExp][] = [
  ['keenetic', /keenetic|zyxel|\bndms\b/i],
  ['mercusys', /mercusys|mwlogin/i],
  ['tplink', /tp-?link|tplinkwifi|tplinkmodem|archer/i],
  ['asus', /\basus|router\.asus|rt-[a-z]{1,2}\d|asuswrt/i],
  ['xiaomi', /xiaomi|miwifi|redmi|小米/i],
  ['huawei-ont', /echolife|hg8\d{3}|hg82\d\d|eg8\d{3}|hn8\d{3}/i],
  ['huawei', /huawei|honor router|ws\d{4}|ax3/i],
  ['zte', /\bzte\b|zxhn|f6\d\d[a-z]?\b/i],
  ['dlink', /d-?link|\bdir-\d|dlinkrouter/i],
  ['tenda', /tenda/i],
  ['netis', /netis/i],
  ['mikrotik', /mikrotik|routeros/i],
  ['sagemcom', /sagemcom|f@st|fast\s?\d{4}/i],
  ['netgear', /netgear|routerlogin/i],
  ['fritz', /fritz!?\s?box|\bavm\b/i],
  ['linksys', /linksys|myrouter\.local/i]
]

/** Recognises the vendor from any text about the router (UPnP manufacturer/model/name, login page title, server header). */
export function detectRouterVendor(text: string, ip?: string): RouterVendor | undefined {
  for (const [v, re] of PATTERNS) if (re.test(text)) return v
  // well-known default addresses, as a last hint
  if (ip === '192.168.31.1') return 'xiaomi'
  if (ip === '192.168.3.1') return 'huawei'
  if (ip === '192.168.100.1') return 'huawei-ont'
  return undefined
}

export interface RouterGuide {
  name: string
  /** Short name that opens the admin page on this vendor's routers (besides the IP). */
  host?: string
  login: string
  upnp: string
  forward: string
}

export function routerGuide(v: RouterVendor | undefined): RouterGuide {
  const pwd = t("пароль, который задали при настройке роутера (если не меняли — на наклейке снизу)")
  switch (v) {
    case 'keenetic':
      return {
        name: 'Keenetic',
        host: 'my.keenetic.net',
        login: t("логин admin и {0}", pwd),
        upnp: t("«Управление» → «Общие настройки» → «Изменить набор компонентов» → отметьте «Служба UPnP» → «Установить обновление». Роутер перезагрузится."),
        forward: t("«Сетевые правила» → «Переадресация» → «Добавить правило»: вход — подключение к интернету, выход — этот компьютер, протокол TCP, порт сервера.")
      }
    case 'tplink':
      return {
        name: 'TP-Link',
        host: 'tplinkwifi.net',
        login: pwd,
        upnp: t("«Дополнительные настройки» → «NAT переадресация» → «UPnP» → включить. В старом интерфейсе: «Переадресация» → «UPnP»."),
        forward: t("«Дополнительные настройки» → «NAT переадресация» → «Виртуальные серверы» → «Добавить». В старом интерфейсе: «Переадресация» → «Виртуальные серверы».")
      }
    case 'mercusys':
      return {
        name: 'Mercusys',
        host: 'mwlogin.net',
        login: pwd,
        upnp: t("«Дополнительные настройки» → «NAT переадресация» → «UPnP» → включить."),
        forward: t("«Дополнительные настройки» → «NAT переадресация» → «Переадресация портов» → «Добавить».")
      }
    case 'asus':
      return {
        name: 'ASUS',
        host: 'router.asus.com',
        login: pwd,
        upnp: t("«Интернет» → вкладка «Подключение» → «Включить UPnP» → «Да» → «Применить»."),
        forward: t("«Интернет» → «Переадресация портов» → включить «Переадресация портов» → «Добавить профиль».")
      }
    case 'xiaomi':
      return {
        name: 'Xiaomi',
        host: 'miwifi.com',
        login: t("пароль администратора, заданный при настройке (часто совпадает с паролем Wi‑Fi)"),
        upnp: t("«Дополнительно» (Advanced) → «UPnP» → включить."),
        forward: t("«Дополнительно» (Advanced) → «Переадресация портов» (Port forwarding) → «Добавить правило».")
      }
    case 'huawei':
      return {
        name: 'Huawei',
        login: pwd,
        upnp: t("«Ещё функции» → «Настройки сети» → «UPnP» → включить."),
        forward: t("«Ещё функции» → «Настройки безопасности» → «NAT» → «Переадресация портов» → «+».")
      }
    case 'huawei-ont':
      return {
        name: t("Huawei (терминал провайдера)"),
        login: t("логин и пароль с наклейки на терминале; если не подходят — спросите у провайдера"),
        upnp: t("«Network Application» → «UPnP» → включить (есть не во всех прошивках провайдеров)."),
        forward: t("«Forward Rules» → «Port Mapping Configuration» → «New».")
      }
    case 'zte':
      return {
        name: t("ZTE (часто роутер провайдера)"),
        login: t("логин и пароль с наклейки на роутере; если не подходят — спросите у провайдера"),
        upnp: t("«Сеть» / «Локальная сеть» → «UPnP» → включить."),
        forward: t("«Приложения» (Application) → «Переадресация портов» (Port Forwarding) → «Добавить».")
      }
    case 'dlink':
      return {
        name: 'D-Link',
        host: 'dlinkrouter.local',
        login: t("логин admin и {0}", pwd),
        upnp: t("«Дополнительно» → «UPnP IGD» → включить."),
        forward: t("«Межсетевой экран» → «Виртуальные серверы» → «Добавить».")
      }
    case 'tenda':
      return {
        name: 'Tenda',
        host: 'tendawifi.com',
        login: pwd,
        upnp: t("«Дополнительные настройки» → «UPnP» → включить."),
        forward: t("«Дополнительные настройки» → «Виртуальный сервер» (Port forwarding) → «Добавить».")
      }
    case 'netis':
      return {
        name: 'Netis',
        host: 'netis.cc',
        login: pwd,
        upnp: t("«Advanced» (справа вверху) → «Forwarding» → «UPnP» → включить."),
        forward: t("«Advanced» (справа вверху) → «Forwarding» → «Virtual Server» → «Add».")
      }
    case 'mikrotik':
      return {
        name: 'MikroTik',
        login: t("логин admin (пароль задаётся при первой настройке)"),
        upnp: t("WebFig/WinBox: «IP» → «UPnP» → Enabled; в «Interfaces» отметьте WAN как External, локальную сеть как Internal."),
        forward: t("«IP» → «Firewall» → «NAT» → «+»: chain dstnat, протокол tcp, Dst. Port = порт сервера, action dst-nat на этот компьютер.")
      }
    case 'sagemcom':
      return {
        name: t("Sagemcom (часто роутер провайдера)"),
        login: t("логин и пароль с наклейки; если не подходят — спросите у провайдера"),
        upnp: t("«Сеть» / «Расширенные настройки» → «UPnP» → включить."),
        forward: t("«Сеть» → «NAT» → «Переадресация портов» (Virtual Servers) → «Добавить».")
      }
    case 'netgear':
      return { name: 'Netgear', host: 'routerlogin.net', login: pwd, upnp: t("«Advanced» → «Advanced Setup» → «UPnP» → включить."), forward: t("«Advanced» → «Advanced Setup» → «Port Forwarding / Port Triggering» → «Add Custom Service».") }
    case 'fritz':
      return { name: 'FRITZ!Box', host: 'fritz.box', login: pwd, upnp: t("«Интернет» → «Разрешённый доступ» → этот компьютер → «Разрешить самостоятельное открытие портов»."), forward: t("«Интернет» → «Разрешённый доступ» → «Перенаправление портов» → «Добавить устройство».") }
    case 'linksys':
      return { name: 'Linksys', host: 'myrouter.local', login: pwd, upnp: t("«Связь» / «Administration» → «UPnP» → включить."), forward: t("«Безопасность» / «Apps and Gaming» → «Single Port Forwarding» → «Добавить».") }
    default:
      return {
        name: t("роутер"),
        login: pwd,
        upnp: t("Найдите пункт «UPnP» (обычно в разделах «Дополнительно», «Сеть», «NAT» или «Advanced») и включите его."),
        forward: t("Найдите «Переадресация портов», «Виртуальные серверы» или «Port Forwarding» и добавьте правило.")
      }
  }
}
