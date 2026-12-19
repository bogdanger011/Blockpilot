// The login page of the 24/7 web panel (no framework: it must load before the app is allowed).

const TEXT = {
  ru: {
    title: 'Вход в BlockPilot',
    sub: 'Панель управления серверами Minecraft',
    username: 'Имя пользователя',
    userHint: 'Владелец может оставить пустым',
    password: 'Пароль',
    login: 'Войти',
    wrong: 'Неверное имя или пароль',
    disabled: 'Доступ отключён владельцем панели',
    haveInvite: 'У меня есть приглашение',
    haveAccount: 'Уже есть учётная запись — войти',
    regTitle: 'Регистрация по приглашению',
    code: 'Код приглашения',
    displayName: 'Как вас показывать (необязательно)',
    newPassword: 'Пароль (не меньше 10 символов)',
    repeat: 'Повторите пароль',
    register: 'Создать учётную запись',
    mismatch: 'Пароли не совпадают',
    badInvite: 'Код неверный, уже использован, отозван или истёк',
    taken: 'Это имя уже занято',
    rate: 'Слишком много попыток. Подождите {0} с.',
    error: 'Не удалось войти: {0}',
    hint: 'Пароль показан в консоли при первом запуске. Забыли — запустите на сервере: blockpilot-server --reset-password',
    totpCode: 'Код из приложения-аутентификатора',
    codeHint: 'или один из резервных кодов',
    needCode: 'Введите код из приложения',
    badCode: 'Код не подошёл. Введите новый код из приложения'
  },
  en: {
    title: 'Sign in to BlockPilot',
    sub: 'Minecraft server control panel',
    username: 'Username',
    userHint: 'The owner may leave it empty',
    password: 'Password',
    login: 'Sign in',
    wrong: 'Wrong username or password',
    disabled: 'Access was switched off by the panel owner',
    haveInvite: 'I have an invitation',
    haveAccount: 'I already have an account — sign in',
    regTitle: 'Sign up with an invitation',
    code: 'Invitation code',
    displayName: 'Display name (optional)',
    newPassword: 'Password (10+ characters)',
    repeat: 'Repeat the password',
    register: 'Create the account',
    mismatch: 'The passwords differ',
    badInvite: 'The code is wrong, used, revoked or expired',
    taken: 'This username is taken',
    rate: 'Too many attempts. Wait {0} s.',
    error: 'Could not sign in: {0}',
    hint: 'The password was printed in the console on the first start. Forgot it? Run on the server: blockpilot-server --reset-password',
    totpCode: 'Code from your authenticator app',
    codeHint: 'or one of the recovery codes',
    needCode: 'Enter the code from your app',
    badCode: 'Wrong code. Enter a new code from the app'
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function LOGIN_HTML(lang: 'ru' | 'en'): string {
  const x = TEXT[lang]
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BlockPilot</title>
<link rel="stylesheet" href="/login.css" />
</head>
<body>
<div class="card" id="card" data-wrong="${esc(x.wrong)}" data-rate="${esc(x.rate)}" data-error="${esc(x.error)}" data-disabled="${esc(x.disabled)}" data-mismatch="${esc(x.mismatch)}" data-bad-invite="${esc(x.badInvite)}" data-taken="${esc(x.taken)}" data-need-code="${esc(x.needCode)}" data-bad-code="${esc(x.badCode)}">
  <div class="logo"><span class="cube"></span><b>BlockPilot</b></div>
  <form id="f">
    <h1>${esc(x.title)}</h1>
    <p class="sub">${esc(x.sub)}</p>
    <label for="u">${esc(x.username)} <span class="opt">· ${esc(x.userHint)}</span></label>
    <input id="u" name="username" autocomplete="username" maxlength="32" autocapitalize="off" spellcheck="false" />
    <label for="p">${esc(x.password)}</label>
    <input id="p" name="password" type="password" autocomplete="current-password" autofocus required maxlength="200" />
    <div id="cw" hidden>
      <label for="c">${esc(x.totpCode)} <span class="opt">· ${esc(x.codeHint)}</span></label>
      <input id="c" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="20" autocapitalize="off" spellcheck="false" />
    </div>
    <button id="b" type="submit">${esc(x.login)}</button>
    <p id="e" class="err" role="alert"></p>
    <p class="hint">${esc(x.hint)}</p>
    <a href="#invite" id="toReg" class="switch">${esc(x.haveInvite)}</a>
  </form>
  <form id="r" hidden>
    <h1>${esc(x.regTitle)}</h1>
    <label for="rc">${esc(x.code)}</label>
    <input id="rc" name="code" required maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="BP-XXXXX-XXXXX-XXXXX-XXXXX" />
    <label for="ru">${esc(x.username)}</label>
    <input id="ru" name="username" required minlength="3" maxlength="32" pattern="[A-Za-z0-9_.\\-]{3,32}" autocomplete="username" autocapitalize="off" spellcheck="false" />
    <label for="rd">${esc(x.displayName)}</label>
    <input id="rd" name="displayName" maxlength="40" autocomplete="nickname" />
    <label for="rp">${esc(x.newPassword)}</label>
    <input id="rp" type="password" required minlength="10" maxlength="200" autocomplete="new-password" />
    <label for="rp2">${esc(x.repeat)}</label>
    <input id="rp2" type="password" required minlength="10" maxlength="200" autocomplete="new-password" />
    <button id="rb" type="submit">${esc(x.register)}</button>
    <p id="re" class="err" role="alert"></p>
    <a href="#" id="toLogin" class="switch">${esc(x.haveAccount)}</a>
  </form>
</div>
<script src="/login.js"></script>
</body>
</html>`
}

export const LOGIN_JS = `(() => {
  const $ = (id) => document.getElementById(id)
  const card = $('card'), f = $('f'), r = $('r')
  const show = (reg) => { f.hidden = reg; r.hidden = !reg; (reg ? $('rc') : $('p')).focus() }
  $('toReg').addEventListener('click', (ev) => { ev.preventDefault(); show(true) })
  $('toLogin').addEventListener('click', (ev) => { ev.preventDefault(); show(false) })
  if (location.hash === '#invite') show(true)
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-blockpilot': '1' }, body: JSON.stringify(body) })
  const why = (res, j) => res.status === 429 ? card.dataset.rate.replace('{0}', j.retryAfter || 60)
    : j.error === 'code' ? card.dataset.needCode
    : j.error === 'badcode' ? card.dataset.badCode
    : res.status === 401 ? card.dataset.wrong
    : res.status === 403 && j.error === 'disabled' ? card.dataset.disabled
    : j.error === 'invite' ? card.dataset.badInvite
    : j.error === 'taken' ? card.dataset.taken
    : card.dataset.error.replace('{0}', j.message || j.error || res.status)
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const b = $('b'), e = $('e')
    b.disabled = true; e.textContent = ''
    try {
      const res = await post('/auth/login', { username: $('u').value.trim(), password: $('p').value, code: $('c').value.trim() })
      const j = await res.json().catch(() => ({}))
      if (res.ok) { location.replace('/'); return }
      e.textContent = why(res, j)
      // the password was right and 2FA is on: ask for the code, keep the password
      if (j.error === 'code' || j.error === 'badcode') { $('cw').hidden = false; $('c').value = ''; $('c').focus() }
      else $('p').select()
    } catch (err) {
      e.textContent = card.dataset.error.replace('{0}', err.message)
    } finally { b.disabled = false }
  })
  r.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const b = $('rb'), e = $('re')
    e.textContent = ''
    if ($('rp').value !== $('rp2').value) { e.textContent = card.dataset.mismatch; return }
    b.disabled = true
    try {
      const res = await post('/auth/register', { code: $('rc').value, username: $('ru').value.trim(), displayName: $('rd').value.trim(), password: $('rp').value })
      const j = await res.json().catch(() => ({}))
      if (res.ok) { location.replace('/'); return }
      e.textContent = why(res, j)
    } catch (err) {
      e.textContent = card.dataset.error.replace('{0}', err.message)
    } finally { b.disabled = false }
  })
})()
`

export const LOGIN_CSS = `
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;background:#121418;color:#e7e9ee;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:16px}
.card{width:100%;max-width:380px;background:#1a1d23;border:1px solid #2a2f38;border-radius:16px;padding:28px;box-shadow:0 20px 60px rgba(0,0,0,.4)}
.logo{display:flex;align-items:center;gap:10px;font-size:15px;margin-bottom:18px}
.cube{width:22px;height:22px;border-radius:5px;background:linear-gradient(135deg,#4ade80,#16a34a);display:inline-block}
h1{font-size:20px;margin:0 0 4px}.sub{color:#9aa1ad;margin:0 0 20px}
label{display:block;font-size:12px;color:#9aa1ad;margin-bottom:6px}
input{width:100%;height:40px;border-radius:10px;border:1px solid #333944;background:#14171c;color:inherit;padding:0 12px;font-size:15px;outline:none}
input:focus{border-color:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.18)}
button{margin-top:14px;width:100%;height:40px;border:0;border-radius:10px;background:#22c55e;color:#052e12;font-weight:600;font-size:14px;cursor:pointer}
button:disabled{opacity:.6}.err{color:#f87171;min-height:20px;margin:10px 0 0}
.hint{color:#6b7280;font-size:12px;margin:8px 0 0}\nlabel+input,input+label{margin-top:0}input{margin-bottom:12px}.opt{color:#6b7280}\n.switch{display:block;margin-top:14px;color:#4ade80;font-size:13px;text-decoration:none}.switch:hover{text-decoration:underline}[hidden]{display:none}
`
