// What the API needs from its surroundings: the desktop window (Electron) or the 24/7 web server
// (headless Node). buildApi() only talks to this interface, so both run the same code.
import type { UpdateStatus } from '@shared/types'

export interface FileFilter {
  name: string
  extensions: string[]
}

export interface Host {
  /** 'desktop' (Electron window) or 'web' (headless server, controlled from a browser). */
  kind: 'desktop' | 'web'
  version: string
  userDataDir: string
  /** Where "save as" dialogs start (desktop folder). */
  desktopDir: string
  /** e.g. "Electron 45" or "Node 22 (web)". */
  runtime: string
  selectDirectory(title: string, defaultPath?: string): Promise<string | null>
  selectFile(title: string, defaultPath?: string, filters?: FileFilter[]): Promise<string | null>
  /** Asks where to save a new file; null when cancelled. */
  saveFile(title: string, defaultName: string, filters?: FileFilter[]): Promise<string | null>
  /** Opens a folder (desktop) — the web host refuses. */
  openPath(path: string): Promise<void>
  /** Shows a file in the file manager (desktop) or downloads it in the browser (web). */
  showItemInFolder(path: string): Promise<void> | void
  /** Opens an http(s) link: the system browser (desktop) or a new tab of the controlling browser (web). */
  openExternal(url: string): Promise<void>
  /** Event to the UI (progress of long tasks). */
  send(event: string, payload: unknown): void
  minimize(): void
  toggleMaximize(): void
  close(): void
  quit(): void
}

export interface UpdaterLike {
  status: UpdateStatus
  check(): Promise<UpdateStatus>
}
