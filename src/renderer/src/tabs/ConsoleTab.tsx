import { SquareTerminal } from 'lucide-react'
import { useApp } from '../store'
import { Card } from '../components/ui'
import { ConsoleView } from '../components/ConsoleView'
import { t } from '@shared/i18n'

export function ConsoleTab({ serverId }: { serverId: string }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  return (
    <Card
      className="h-full"
      icon={<SquareTerminal className="size-4" />}
      title={t("Консоль сервера")}
      subtitle={
        server?.state.status === 'online'
          ? t("stdout/stderr процесса Java в реальном времени · команды отправляются в stdin{0}", server.state.rconConnected ? t(" (RCON активен)") : '')
          : t("Вывод появится после запуска сервера")
      }
      bodyClassName="overflow-hidden rounded-b-xl"
    >
      <ConsoleView serverId={serverId} />
    </Card>
  )
}
