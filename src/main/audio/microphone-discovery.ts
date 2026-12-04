import type { BrowserWindow } from 'electron'

/** Expose device names in setup, while denying requests to open a microphone. */
export function enableMicrophoneDiscovery(window: BrowserWindow, active: () => boolean): void {
  window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    active() && !window.isDestroyed() && contents === window.webContents && permission === 'media' && details.mediaType === 'audio')
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
}
