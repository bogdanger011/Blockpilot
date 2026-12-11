// The login page of the 24/7 web panel (no framework: it must load before the app is allowed).

const TEXT = {
  ru: {
    title: 'Вход в BlockPilot',
    sub: 'Панель управления серверами Minecraft',
    password: 'Пароль',
    login: 'Войти',
    wrong: 'Неверный пароль',
    rate: 'Слишком много попыток. Подождите {0} с.',
    error: 'Не удалось войти: {0}',
    hint: 'Пароль показан в консоли при первом запуске. Забыли — запустите на сервере: blockpilot-server --reset-password'
  },
  en: {
    title: 'Sign in to BlockPilot',
    sub: 'Minecraft server control panel',
    password: 'Password',
    login: 'Sign in',
    wrong: 'Wrong password',
    rate: 'Too many attempts. Wait {0} s.',
    error: 'Could not sign in: {0}',
    hint: 'The password was printed in the console on the first start. Forgot it? Run on the server: blockpilot-server --reset-password'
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
<form id="f" class="card" data-wrong="${esc(x.wrong)}" data-rate="${esc(x.rate)}" data-error="${esc(x.error)}">
  <div class="logo"><span class="cube"></span><b>BlockPilot</b></div>
  <h1>${esc(x.title)}</h1>
  <p class="sub">${esc(x.sub)}</p>
  <label for="p">${esc(x.password)}</label>
  <input id="p" name="password" type="password" autocomplete="current-password" autofocus required maxlength="200" />
  <button id="b" type="submit">${esc(x.login)}</button>
  <p id="e" class="err" role="alert"></p>
  <p class="hint">${esc(x.hint)}</p>
</form>
<script src="/login.js"></script>
</body>
</html>`
}

export const LOGIN_JS = `(() => {
  const f = document.getElementById('f'), p = document.getElementById('p'), b = document.getElementById('b'), e = document.getElementById('e')
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    b.disabled = true; e.textContent = ''
    try {
      const r = await fetch('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-blockpilot': '1' }, body: JSON.stringify({ password: p.value }) })
      const j = await r.json().catch(() => ({}))
      if (r.ok) { location.replace('/'); return }
      e.textContent = r.status === 429 ? f.dataset.rate.replace('{0}', j.retryAfter || 60) : r.status === 401 ? f.dataset.wrong : f.dataset.error.replace('{0}', j.error || r.status)
      p.select()
    } catch (err) {
      e.textContent = f.dataset.error.replace('{0}', err.message)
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
.hint{color:#6b7280;font-size:12px;margin:8px 0 0}
`
