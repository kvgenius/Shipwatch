// Runs in the report page before its own script. It hands the page its few asks of the app: merge a PR, close one, retry what is waiting ("Fetch now"), and keep or re-read the repo catalog.
// The page gets no other access; the app (main.ts) checks the request and asks the user before anything happens.

import { contextBridge, ipcRenderer } from 'electron'

// Only the app's own page (a file) gets these. The live server's page brings its own `window.shipwatch`, which talks
// to that server; exposing this one there would take its place and send the page's asks to the wrong place.
const pageProtocol = (globalThis as { location?: { protocol?: string } }).location?.protocol
if (pageProtocol === 'file:') contextBridge.exposeInMainWorld('shipwatch', {
  mergePr: (repo: string, number: number): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('shipwatch:merge', repo, number),
  closePr: (repo: string, number: number): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('shipwatch:close', repo, number),
  saveCatalogMeta: (id: string, meta: unknown): Promise<{ ok: boolean; message?: string; catalog?: unknown }> => ipcRenderer.invoke('shipwatch:catalog-save', id, meta),
  syncCatalog: (): Promise<{ ok: boolean; message?: string }> => ipcRenderer.invoke('shipwatch:catalog-sync'),
  fetchNow: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('shipwatch:fetch-now'),
})
