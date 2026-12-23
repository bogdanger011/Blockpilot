import { useEffect } from 'react'
import { supportsAddons } from '@shared/minecraft'
import { Plus, Server } from 'lucide-react'
import { useApp, useSelected } from './store'
import { TitleBar } from './components/TitleBar'
import { Sidebar } from './components/Sidebar'
import { ServerHeader } from './components/ServerHeader'
import { JavaFixBanner } from './components/JavaFixBanner'
import { FailedLoginBanner } from './components/FailedLoginBanner'
import { HardcoreWipeBanner } from './components/HardcoreWipeBanner'
import { TabsBar } from './components/TabsBar'
import { Toasts } from './components/Toasts'
import { GlobalDrop } from './components/GlobalDrop'
import { Button, EmptyState, Spinner } from './components/ui'
import { DashboardTab } from './tabs/DashboardTab'
import { ConsoleTab } from './tabs/ConsoleTab'
import { PlayersTab } from './tabs/PlayersTab'
import { ModsTab } from './tabs/ModsTab'
import { FilesTab } from './tabs/FilesTab'
import { PropertiesTab } from './tabs/PropertiesTab'
import { AdminTab } from './tabs/AdminTab'
import { BackupsTab } from './tabs/BackupsTab'
import { UpdatesTab } from './tabs/UpdatesTab'
import { AddServerDialog } from './dialogs/AddServerDialog'
import { ServerSettingsDialog } from './dialogs/ServerSettingsDialog'
import { AppSettingsDialog } from './dialogs/AppSettingsDialog'
import { UsersDialog } from './dialogs/UsersDialog'
import { ModSecurityDialog } from './dialogs/ModSecurityDialog'
import { EulaDialog } from './dialogs/EulaDialog'
import { ConnectDialog } from './dialogs/ConnectDialog'
import { LimitDialog } from './dialogs/LimitDialog'
import { ModDoctorDialog } from './dialogs/ModDoctorDialog'
import { ToolsDialog } from './dialogs/ToolsDialog'
import { WorldDialog } from './dialogs/WorldDialog'
import { VpsDialog } from './dialogs/VpsDialog'
import { CloneDialog } from './dialogs/CloneDialog'
import { DiagnosisBanner } from './components/DiagnosisBanner'
import { BanScreen, ConsentScreen } from './components/CloudGate'
import { Onboarding } from './components/Onboarding'
import { ConfirmDialog } from './dialogs/ConfirmDialog'
import { PlayerDrawer } from './players/PlayerDrawer'
import { PlayerActionDialog } from './players/PlayerActionDialog'
import { t } from '@shared/i18n'
import { useCan } from './access'
import { useAppearance } from './appearance'

function Content() {
  const server = useSelected()
  const tab = useApp((s) => s.tab)
  const openDialog = useApp((s) => s.openDialog)
  const canCreate = useCan('server.create')
  if (!server && !canCreate) {
    return <EmptyState icon={<Server className="size-5" />} title={t("Пока нет доступных серверов")} text={t("Владелец панели ещё не открыл вам ни одного сервера.")} />
  }
  if (!server) {
    return (
      <EmptyState
        icon={<Server className="size-5" />}
        title={t("Добавьте первый сервер")}
        text={t("Импортируйте папку существующего сервера Minecraft или создайте новый: BlockPilot скачает Paper, Fabric, Forge, NeoForge, Vanilla или Purpur.")}
        action={
          <Button variant="primary" size="lg" icon={<Plus className="size-4" />} onClick={() => openDialog({ kind: 'add' })}>
            {t("Добавить сервер")}
          </Button>
        }
      />
    )
  }
  const id = server.config.id
  const addons = supportsAddons(server.config.type)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ServerHeader server={server} />
      <JavaFixBanner server={server} />
      <DiagnosisBanner server={server} />
      <HardcoreWipeBanner server={server} />
      <FailedLoginBanner server={server} />
      <TabsBar playersOnline={server.state.playersOnline} mods={addons} />
      <div key={`${id}:${tab}`} className="min-h-0 flex-1 p-5 animate-fade-in">
        {(tab === 'dashboard' || (tab === 'mods' && !addons)) && <DashboardTab serverId={id} />}
        {tab === 'console' && <ConsoleTab serverId={id} />}
        {tab === 'players' && <PlayersTab serverId={id} />}
        {tab === 'mods' && addons && <ModsTab serverId={id} />}
        {tab === 'files' && <FilesTab serverId={id} />}
        {tab === 'properties' && <PropertiesTab serverId={id} />}
        {tab === 'admin' && <AdminTab serverId={id} />}
        {tab === 'backups' && <BackupsTab serverId={id} />}
        {tab === 'updates' && <UpdatesTab serverId={id} />}
      </div>
      <PlayerDrawer serverId={id} />
      <PlayerActionDialog serverId={id} />
    </div>
  )
}

function Dialogs() {
  const dialog = useApp((s) => s.dialog)
  if (!dialog) return null
  switch (dialog.kind) {
    case 'add':
      return <AddServerDialog />
    case 'server-settings':
      return <ServerSettingsDialog id={dialog.id} />
    case 'app-settings':
      return <AppSettingsDialog />
    case 'users':
      return <UsersDialog />
    case 'eula':
      return <EulaDialog id={dialog.id} />
    case 'connect':
      // a new server is a new dialog: nothing of the previous server's report or checks survives
      return <ConnectDialog key={dialog.id} id={dialog.id} />
    case 'limit':
      return <LimitDialog />
    case 'tools':
      return <ToolsDialog id={dialog.id} />
    case 'world':
      return <WorldDialog id={dialog.id} />
    case 'vps':
      return <VpsDialog />
    case 'clone':
      return <CloneDialog key={dialog.id} id={dialog.id} />
    case 'mods-doctor':
      return <ModDoctorDialog id={dialog.id} fromStart={dialog.fromStart} />
    case 'mod-security':
      return <ModSecurityDialog id={dialog.id} fromStart={dialog.fromStart} />
  }
}

function CloudGates() {
  const cloud = useApp((s) => s.cloud)
  if (!cloud?.enabled) return null
  if (!cloud.consent) return <ConsentScreen />
  if (cloud.banned) return <BanScreen reason={cloud.banReason} />
  return null
}

export function App() {
  const ready = useApp((s) => s.ready)
  const init = useApp((s) => s.init)
  const sidebarRight = useAppearance((s) => s.a.sidebar === 'right')
  useEffect(() => {
    void init()
  }, [init])

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      {!ready ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-6" />
        </div>
      ) : (
        <div className={sidebarRight ? 'flex min-h-0 flex-1 flex-row-reverse' : 'flex min-h-0 flex-1'}>
          <Sidebar />
          <main className="min-w-0 flex-1 bg-app">
            <Content />
          </main>
        </div>
      )}
      <Dialogs />
      <CloudGates />
      <Onboarding />
      <ConfirmDialog />
      <Toasts />
      <GlobalDrop />
    </div>
  )
}
