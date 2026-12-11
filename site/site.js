// Picks the right installer for the visitor's OS from the latest GitHub release,
// switches screenshots, and opens them full size. The page works without it.
;(() => {
  const REPO = 'bogdanger011/Blockpilot'
  const ua = navigator.userAgent
  const os = /Windows/i.test(ua) ? 'win' : /Mac/i.test(ua) ? 'mac' : /Linux|X11/i.test(ua) && !/Android/i.test(ua) ? 'linux' : ''
  const osAsset = { win: 'exe', mac: 'arm64.dmg', linux: 'AppImage' }[os]
  const osName = { win: 'Windows', mac: 'macOS', linux: 'Linux' }[os]

  const main = document.getElementById('dl-main')
  if (main && osName) main.textContent = `Скачать для ${osName}`
  if (main && !osName) {
    main.textContent = 'Скачать'
    main.href = '#download'
  }
  if (osAsset) document.querySelector(`.dl[data-asset="${osAsset}"]`)?.classList.add('mine')

  fetch(`https://api.github.com/repos/${REPO}/releases/latest`)
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((rel) => {
      const assets = rel.assets || []
      const find = (suffix) => assets.find((a) => a.name.endsWith(suffix) && !a.name.endsWith('.blockmap'))
      document.querySelectorAll('.dl[data-asset]').forEach((el) => {
        const a = find(el.dataset.asset)
        if (a) {
          el.href = a.browser_download_url
          el.querySelector('span').textContent += ` · ${(a.size / 1048576).toFixed(0)} МБ`
        }
      })
      const mine = osAsset && find(osAsset)
      if (mine && main) main.href = mine.browser_download_url
      const ver = document.getElementById('dl-version')
      if (ver && rel.tag_name) ver.textContent = `Версия ${rel.tag_name.replace(/^v/, '')} · бесплатно · без рекламы`
    })
    .catch(() => {})

  // screenshots
  const img = document.getElementById('shot-img')
  const cap = document.getElementById('shot-cap')
  const tabs = [...document.querySelectorAll('.tabs [role="tab"]')]
  const select = (btn) => {
    tabs.forEach((b) => b.setAttribute('aria-selected', String(b === btn)))
    img.src = `img/${btn.dataset.shot}.jpg`
    img.alt = cap.textContent = btn.dataset.cap
  }
  tabs.forEach((btn, i) => {
    btn.addEventListener('click', () => select(btn))
    btn.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (!d) return
      const next = tabs[(i + d + tabs.length) % tabs.length]
      next.focus()
      select(next)
    })
  })

  // lightbox
  const box = document.getElementById('lightbox')
  const boxImg = box.querySelector('img')
  document.querySelectorAll('.hero-shot img, .shot img').forEach((el) =>
    el.addEventListener('click', () => {
      boxImg.src = el.currentSrc || el.src
      boxImg.alt = el.alt
      box.hidden = false
    })
  )
  const close = () => (box.hidden = true)
  box.addEventListener('click', close)
  document.addEventListener('keydown', (e) => e.key === 'Escape' && close())
})()
