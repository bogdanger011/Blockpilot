// App updates from the UI: check, restart into the downloaded version, or download by hand.
import { api } from './api'
import { run, useApp } from './store'
import { t } from '@shared/i18n'

export const RELEASES_URL = 'https://github.com/bogdanger011/Blockpilot/releases/latest'

/** Checks GitHub Releases now and tells the result in a toast. */
export async function checkForUpdates(): Promise<void> {
  const u = await run(() => api.app.checkUpdates())
  if (!u) return
  useApp.setState({ update: u })
  const toast = useApp.getState().toast
  if (u.state === 'latest') toast('success', t("Установлена последняя версия"), `BlockPilot ${u.currentVersion}`)
  else if (u.state === 'downloading') toast('info', t("Найдено обновление {0}", u.version ?? ''), t("Загружается в фоне, потом появится кнопка «Перезапустить и обновить»."))
  else if (u.state === 'error') toast('error', t("Не удалось проверить обновления"), t("Скачайте новую версию вручную: {0}", RELEASES_URL))
  else if (u.state === 'dev') toast('info', t("Режим разработки — обновления отключены"))
}

/** Restarts into the downloaded version (running servers are stopped gracefully after a confirmation). */
export async function installUpdate(): Promise<void> {
  const running = useApp.getState().servers.some((s) => s.state.status !== 'offline' && s.state.status !== 'crashed')
  if (
    running &&
    !(
      await useApp.getState().confirm({
        title: t("Перезапустить для обновления?"),
        message: t("Запущенные серверы будут корректно остановлены (с сохранением миров). После обновления запустите их снова."),
        confirmLabel: t("Обновить@@app")
      })
    ).ok
  )
    return
  void api.app.installUpdate()
}

export const downloadUpdateManually = () => void api.app.openExternal(RELEASES_URL)
