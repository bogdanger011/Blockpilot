// Before BlockPilot changes the Windows firewall (rule for the server port, unblocking Java), antivirus programs
// often raise an alarm: a program runs netsh with administrator rights. Warn first, so the user is not scared and
// knows what to do if the antivirus blocks it.
import { readStore, writeStore } from '../lib/storage'
import { useApp } from '../store'
import { t } from '@shared/i18n'

const KEY = 'cc:antivirus-notice-hidden'

/** true = go on; false = the user cancelled. */
export async function confirmAntivirus(): Promise<boolean> {
  if (readStore(KEY) === '1') return true
  const r = await useApp.getState().confirm({
    title: t("Сейчас может сработать антивирус"),
    message: t(
      "Чтобы друзья могли зайти, BlockPilot добавит разрешение в брандмауэр Windows. Windows спросит права администратора, а антивирус может громко предупредить или заблокировать это — так он реагирует на любые изменения брандмауэра.\n\nПеред тем как продолжить, временно отключите антивирус (или нажмите в его окне «Разрешить»). После настройки включите антивирус обратно."
    ),
    confirmLabel: t("Антивирус отключён, продолжить"),
    checkbox: { label: t("Больше не показывать"), defaultChecked: false }
  })
  if (r.ok && r.checked) writeStore(KEY, '1')
  return r.ok
}
