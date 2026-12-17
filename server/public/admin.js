// BlockPilot Cloud admin panel. Vanilla JS; all data is rendered with textContent (no innerHTML with data),
// because Telegram usernames and app-reported fields are user-controlled.
;(() => {
  'use strict'
  const app = document.getElementById('app')

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else if (k === 'class') el.className = v
      else el.setAttribute(k, v === true ? '' : String(v))
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)))
    return el
  }

  async function api(path, body) {
    const res = await fetch(`/admin/api/${path}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json', 'X-BP-Admin': '1' } : {},
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await res.json().catch(() => ({}))
    if (res.status === 401 && path !== 'login') {
      renderLogin()
      throw new Error('Нужно войти')
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    return data
  }

  function toast(text) {
    const t = h('div', { class: 'toast' }, text)
    document.body.append(t)
    setTimeout(() => t.remove(), 3500)
  }

  const ago = (ts) => {
    if (!ts) return '—'
    const s = Math.round((Date.now() - ts) / 1000)
    if (s < 60) return 'только что'
    if (s < 3600) return `${Math.round(s / 60)} мин назад`
    if (s < 86400) return `${Math.round(s / 3600)} ч назад`
    return `${Math.round(s / 86400)} дн назад`
  }
  const dt = (ts) => (ts ? new Date(ts).toLocaleString('ru-RU') : '—')
  const logo = () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 64 64')
    svg.setAttribute('class', 'logo')
    for (const [d, fill] of [
      ['M32 6 L54 18.5 L32 31 L10 18.5 Z', '#4ade80'],
      ['M10 18.5 L32 31 L32 58 L10 45.5 Z', '#22c55e'],
      ['M32 31 L54 18.5 L54 45.5 L32 58 Z', '#15803d'],
      ['M32 10.5 L40.5 21.2 L32 18.4 L23.5 21.2 Z', '#fff']
    ]) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      p.setAttribute('d', d)
      p.setAttribute('fill', fill)
      svg.append(p)
    }
    return svg
  }

  // ------------------------------------------------------------------ login

  function renderLogin() {
    const pw = h('input', { type: 'password', placeholder: 'Пароль администратора', autocomplete: 'current-password', class: 'w100' })
    const err = h('div', { class: 'err' })
    const submit = async (e) => {
      e.preventDefault()
      err.textContent = ''
      try {
        await api('login', { password: pw.value })
        renderMain()
      } catch (ex) {
        err.textContent = ex.message === 'wrong password' ? 'Неверный пароль' : ex.message
      }
    }
    app.replaceChildren(
      h('div', { class: 'center' }, h('form', { class: 'login', onsubmit: submit }, h('div', { class: 'brand' }, logo(), h('h1', {}, 'BlockPilot Cloud')), h('p', {}, 'Админ-панель: пользователи, баны, лимиты, платежи'), pw, h('button', { class: 'btn primary w100 mt12', type: 'submit' }, 'Войти'), err))
    )
    pw.focus()
  }

  // ------------------------------------------------------------------ main

  const state = { tab: 'users', q: '', filter: '', offset: 0 }
  let cardsEl, bodyEl

  async function renderMain() {
    cardsEl = h('div', { class: 'cards' })
    bodyEl = h('div')
    const tabs = h('div', { class: 'tabs' })
    for (const [id, label] of [
      ['users', 'Пользователи'],
      ['payments', 'Платежи ⭐'],
      ['audit', 'Журнал действий'],
      ['settings', 'Настройки']
    ]) {
      tabs.append(
        h('button', { class: `tab${state.tab === id ? ' on' : ''}`, onclick: () => { state.tab = id; renderMain() } }, label)
      )
    }
    app.replaceChildren(
      h('header', {}, logo(), h('h1', {}, 'BlockPilot Cloud'), h('span', { class: 'sub' }, 'админ-панель'), h('span', { class: 'sp' }), h('button', { class: 'btn sm', onclick: async () => { await api('logout', {}); renderLogin() } }, 'Выйти')),
      h('main', {}, cardsEl, tabs, bodyEl)
    )
    await loadOverview()
    if (state.tab === 'users') await loadUsers()
    if (state.tab === 'payments') await loadPayments()
    if (state.tab === 'audit') await loadAudit()
    if (state.tab === 'settings') await loadSettings()
  }

  let overview = null
  async function loadOverview() {
    overview = await api('overview')
    const s = overview.stats
    cardsEl.replaceChildren(
      ...[
        ['Установок', s.installs],
        ['Активны за сутки', s.active24h],
        ['Активны за неделю', s.active7d],
        ['Привязали Telegram', s.linked],
        ['Забанено', s.banned],
        ['Платежей', s.payments],
        ['Заработано', `${s.stars} ⭐`],
        ['Приглашено друзей', s.referrals ?? 0],
        ['Серверов у всех', s.servers]
      ].map(([l, v]) => h('div', { class: 'card' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, String(v))))
    )
  }

  async function act(path, body, okText) {
    try {
      await api(path, body || {})
      toast(okText)
      await renderMain()
    } catch (e) {
      toast(`Ошибка: ${e.message}`)
    }
  }

  async function loadUsers() {
    const search = h('input', { placeholder: 'Поиск: ID, @username, Telegram ID, ОС', value: state.q })
    let t
    search.addEventListener('input', () => {
      clearTimeout(t)
      t = setTimeout(() => { state.q = search.value; state.offset = 0; loadUsers() }, 300)
    })
    const filter = h('select', { onchange: (e) => { state.filter = e.target.value; state.offset = 0; loadUsers() } })
    for (const [v, l] of [['', 'Все'], ['active', 'Активные за сутки'], ['linked', 'С Telegram'], ['paid', 'Платившие'], ['banned', 'Забаненные']]) filter.append(h('option', { value: v, selected: state.filter === v }, l))
    const data = await api(`installs?q=${encodeURIComponent(state.q)}&filter=${state.filter}&limit=50&offset=${state.offset}`)
    const rows = data.rows.map((r) => {
      const banned = r.banned || r.tg_banned
      const tgName = r.tg_id ? (r.tg_username ? `@${r.tg_username}` : r.tg_first_name || String(r.tg_id)) : null
      return h(
        'tr',
        {},
        h('td', {}, h('div', { class: 'mono' }, r.id.slice(0, 8)), h('div', { class: 'sub' }, `${r.os || '?'} ${r.arch || ''} · v${r.app_version || '?'} · ${r.locale || ''}`)),
        h('td', {}, tgName ? h('div', {}, tgName, h('div', { class: 'sub mono' }, `id ${r.tg_id} · куплено +${r.tg_extra}` + (r.tg_referrals ? ` · друзей ${r.tg_referrals} (+${r.tg_ref_servers})` : '') + (r.tg_donated ? ` · донаты ${r.tg_donated} ⭐ (+${r.tg_donor_servers})` : '') + (r.tg_plus_until ? ` · BlockPilot+ до ${new Date(r.tg_plus_until).toLocaleDateString('ru-RU')}${r.tg_plus_paid ? '' : ' 🎁'}` : '') + (r.tg_sub_servers ? ` (+${r.tg_sub_servers})` : ''))) : h('span', { class: 'sub' }, 'не привязан')),
        h('td', {}, h('b', {}, `${r.servers_count} / ${r.max_servers}`), h('div', { class: 'sub' }, `бонус +${r.bonus_servers}`)),
        h('td', {}, ago(r.last_seen), h('div', { class: 'sub' }, `с ${dt(r.created_at)} · ${r.checkins} заходов`)),
        h('td', {}, banned ? h('span', { class: 'badge b-red', title: r.ban_reason || r.tg_ban_reason || '' }, r.banned ? 'БАН' : 'БАН TG') : Date.now() - r.last_seen < 86400000 ? h('span', { class: 'badge b-green' }, 'АКТИВЕН') : h('span', { class: 'badge b-gray' }, 'НЕАКТИВЕН'), banned ? h('div', { class: 'sub' }, r.ban_reason || r.tg_ban_reason || '') : null),
        h(
          'td',
          {},
          h(
            'div',
            { class: 'acts' },
            r.banned
              ? h('button', { class: 'btn sm', onclick: () => act(`installs/${r.id}/unban`, {}, 'Разбанено') }, 'Разбанить')
              : h('button', { class: 'btn sm danger', onclick: () => { const reason = prompt('Причина бана установки:', 'Нарушение правил'); if (reason !== null) act(`installs/${r.id}/ban`, { reason }, 'Установка забанена') } }, 'Бан'),
            h('button', { class: 'btn sm', onclick: () => { const v = prompt('Бонусные слоты для этой установки (сверх бесплатных):', String(r.bonus_servers)); if (v !== null) act(`installs/${r.id}/bonus`, { value: Number(v) }, 'Бонус изменён') } }, 'Бонус'),
            r.tg_id ? h('button', { class: 'btn sm', onclick: () => { const v = prompt('Купленные слоты Telegram-аккаунта (действуют на все его установки):', String(r.tg_extra)); if (v !== null) act(`tg/${r.tg_id}/slots`, { value: Number(v) }, 'Слоты изменены') } }, 'Слоты TG') : null,
            r.tg_id ? h('button', { class: 'btn sm', onclick: () => { const v = prompt('Подарить BlockPilot+ на сколько дней? (продлевает текущую подписку; 0 — снять все подарки)', '30'); if (v !== null && /^\d+$/.test(v.trim())) act(`tg/${r.tg_id}/plus`, { days: Number(v) }, Number(v) > 0 ? 'BlockPilot+ подарен' : 'Подарки сняты') } }, 'BlockPilot+') : null,
            r.tg_id
              ? r.tg_banned
                ? h('button', { class: 'btn sm', onclick: () => act(`tg/${r.tg_id}/unban`, {}, 'Telegram разбанен') }, 'Разбан TG')
                : h('button', { class: 'btn sm danger', onclick: () => { const reason = prompt('Причина бана Telegram-аккаунта (все его установки):', 'Нарушение правил'); if (reason !== null) act(`tg/${r.tg_id}/ban`, { reason }, 'Telegram забанен') } }, 'Бан TG')
              : null
          )
        )
      )
    })
    const pager = h(
      'div',
      { class: 'pager' },
      `Показано ${data.rows.length ? state.offset + 1 : 0}–${state.offset + data.rows.length} из ${data.total}`,
      h('button', { class: 'btn sm', disabled: state.offset === 0, onclick: () => { state.offset = Math.max(0, state.offset - 50); loadUsers() } }, '←'),
      h('button', { class: 'btn sm', disabled: state.offset + 50 >= data.total, onclick: () => { state.offset += 50; loadUsers() } }, '→')
    )
    bodyEl.replaceChildren(
      h('div', { class: 'toolbar' }, search, filter, h('button', { class: 'btn sm', onclick: () => loadUsers() }, 'Обновить')),
      h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, ...['Установка', 'Telegram', 'Серверы', 'Активность', 'Статус', 'Действия'].map((x) => h('th', {}, x)))), h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: 6, class: 'sub' }, 'Никого не найдено')))), pager)
    )
    if (document.activeElement !== search && state.q) search.focus()
  }

  async function loadPayments() {
    const data = await api('payments')
    bodyEl.replaceChildren(
      h(
        'div',
        { class: 'panel' },
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, ...['Дата', 'Покупатель', 'Пакет', 'Звёзды', 'Слоты', 'Статус', ''].map((x) => h('th', {}, x)))),
          h(
            'tbody',
            {},
            data.rows.length
              ? data.rows.map((p) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, dt(p.created_at)),
                    h('td', {}, p.tg_username ? `@${p.tg_username}` : String(p.tg_user_id), h('div', { class: 'sub mono' }, p.charge_id.slice(0, 24))),
                    h('td', {}, p.pack_id),
                    h('td', {}, `${p.stars} ⭐`),
                    h('td', {}, `+${p.servers}`),
                    h('td', {}, p.refunded_at ? h('span', { class: 'badge b-gray' }, `ВОЗВРАТ ${dt(p.refunded_at)}`) : h('span', { class: 'badge b-green' }, 'ОПЛАЧЕН')),
                    h('td', {}, p.refunded_at ? null : h('button', { class: 'btn sm danger', onclick: () => { if (confirm(`Вернуть ${p.stars} ⭐ и забрать ${p.servers} слот(ов)?`)) act(`payments/${encodeURIComponent(p.charge_id)}/refund`, {}, 'Звёзды возвращены') } }, 'Вернуть'))
                  )
                )
              : h('tr', {}, h('td', { colspan: 7, class: 'sub' }, 'Платежей пока нет'))
          )
        )
      )
    )
  }

  async function loadAudit() {
    const data = await api('audit')
    bodyEl.replaceChildren(
      h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, ...['Время', 'Кто', 'Действие', 'Объект', 'Детали'].map((x) => h('th', {}, x)))), h('tbody', {}, data.rows.map((a) => h('tr', {}, h('td', {}, dt(a.at)), h('td', { class: 'mono' }, a.actor), h('td', {}, a.action), h('td', { class: 'mono' }, a.target || ''), h('td', { class: 'mono sub' }, a.details || ''))))))
    )
  }

  async function loadSettings() {
    const c = overview.config
    bodyEl.replaceChildren(
      h(
        'div',
        { class: 'panel' },
        h(
          'div',
          { class: 'kv' },
          h('div', {}, 'Бесплатных серверов'),
          h('div', {}, String(c.freeServers)),
          h('div', {}, 'Пакеты'),
          h('div', {}, c.packs.map((p) => `+${p.servers} — ${p.stars} ⭐`).join(' · ')),
          h('div', {}, 'Telegram-бот'),
          h('div', {}, c.botEnabled ? `@${c.botUsername}` : 'выключен (нет BOT_TOKEN)'),
          h('div', {}, 'Публичный ключ сервера'),
          h('div', { class: 'mono pk' }, c.publicKey),
          h('div', {}, ''),
          h('div', { class: 'sub' }, 'Этот ключ вшивается в сборку приложения (MAIN_VITE_CLOUD_PUBLIC_KEY). Лимиты и пакеты меняются в .env на сервере.')
        )
      )
    )
  }

  api('me')
    .then((r) => (r.admin ? renderMain() : renderLogin()))
    .catch(() => renderLogin())
})()
