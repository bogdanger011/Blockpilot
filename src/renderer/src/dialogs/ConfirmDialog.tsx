import { useEffect, useState } from 'react'
import { AlertTriangle, HelpCircle } from 'lucide-react'
import { useApp } from '../store'
import { Button, Modal } from '../components/ui'
import { t } from '@shared/i18n'

export function ConfirmDialog() {
  const req = useApp((s) => s.confirmReq)
  const [checked, setChecked] = useState(false)
  useEffect(() => setChecked(req?.checkbox?.defaultChecked ?? false), [req])
  if (!req) return null
  return (
    <Modal
      open
      width={440}
      onClose={() => req.resolve({ ok: false, checked })}
      title={req.title}
      icon={req.danger ? <AlertTriangle className="size-4 text-danger" /> : <HelpCircle className="size-4" />}
      footer={
        <>
          <Button variant="ghost" onClick={() => req.resolve({ ok: false, checked })}>
            {t("Отмена")}
          </Button>
          <Button variant={req.danger ? 'danger-solid' : 'primary'} autoFocus onClick={() => req.resolve({ ok: true, checked })}>
            {req.confirmLabel ?? t("Подтвердить")}
          </Button>
        </>
      }
    >
      <p className="text-[12.5px] leading-relaxed text-ink-2 whitespace-pre-line">{req.message}</p>
      {req.checkbox && (
        <label className="mt-3 flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
          <input type="checkbox" className="size-4 accent-[#22c55e]" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          {req.checkbox.label}
        </label>
      )}
    </Modal>
  )
}
