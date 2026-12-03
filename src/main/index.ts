import { SpeechConnection } from './speech-connection'
import { applyProfileReset, completeProfileReset } from './workspace-reset'
import { installPrivateLogging } from './private-logging'
import { app, BrowserWindow, dialog, ipcMain, Menu, Tray, session, protocol } from 'electron'
import { MeetingStore } from './db/repository'
import { savedNotesSettings } from './insights/settings'
import { networkGuard } from './network-guard'
import { isAbsolute, join } from 'node:path'
import { getAppSpeech, initializeAppSpeech } from './speech-service'
import { FixturePlayer } from './fixture-player'
import { installPhase2 } from './phase2'
import { ipcChannels } from '../shared/ipc-channels'
import { fixtureCommandSchema } from '../shared/schemas'
import { startCaptureTest } from './audio/capture-test'
import type { CaptureTestMode } from './audio/capture-test'
import type { RecordingBackend } from '../shared/phase2'
import { applyRequestedEncryption } from './phase5/encryption'
import { applySpeechTuning } from './phase5/speech'

protocol.registerSchemesAsPrivileged([{scheme:'vinxa-audio', privileges:{standard:true, secure:true, supportFetchAPI:true, stream:true}}])

// UI smoke tests use an isolated profile so they cannot change real shortcuts
// or consent receipts, or take over an already running development instance.
if (!app.isPackaged && process.env.VINXA_SMOKE_USER_DATA) {
  if (!isAbsolute(process.env.VINXA_SMOKE_USER_DATA)) throw new Error('Smoke profile must be an absolute path')
  app.setPath('userData', process.env.VINXA_SMOKE_USER_DATA)
}

let mainWindow: BrowserWindow | undefined
let tray: Tray | undefined
let isQuitting = false
let hideRequested = false
let fixturePlayer: FixturePlayer | undefined
let captureTest: Awaited<ReturnType<typeof startCaptureTest>>
let removeNativeCloseHooks: (() => void) | undefined
let disposePhase2: (() => Promise<void>) | undefined
const requestedCaptureMode = process.env.VINXA_CAPTURE_TEST
const captureMode: CaptureTestMode | undefined = requestedCaptureMode === 'mic' || requestedCaptureMode === 'system' || requestedCaptureMode === 'both'
  ? requestedCaptureMode : undefined

function openLibrary(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  hideRequested = false
  mainWindow.setSkipTaskbar(false)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function hideLibrary(): void {
  if (isQuitting || hideRequested) return
  hideRequested = true
  const window = mainWindow
  setImmediate(() => {
    if (!hideRequested || isQuitting || !window || window.isDestroyed()) return
    window.hide()
    window.setSkipTaskbar(true)
  })
}

function createTray(): void {
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray.ico')
    : join(app.getAppPath(), 'resources', 'tray.ico')
  tray = new Tray(iconPath)
  tray.setToolTip('Vinxa Desktop — Idle')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Start', enabled: false },
    { label: 'Pause', enabled: false },
    { label: 'Stop', enabled: false },
    { type: 'separator' },
    { label: 'Open Library', click: openLibrary },
    { label: 'Quit', click: () => app.quit() }
  ]))
  tray.on('double-click', openLibrary)
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 853,
    minHeight: 480,
    show: false,
    backgroundColor: '#F5F5F0',
    closable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(__dirname, '../preload/index.js')
    }
  })

  // Native borders/menu height vary with Windows scaling. Preserve the tested
  // minimum client area rather than assuming a title-bar size in window DIPs.
  const fitMinimum = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const outer = mainWindow.getBounds(), client = mainWindow.getContentBounds(), current = mainWindow.getMinimumSize()
    const width = 853 + outer.width - client.width, height = 480 + outer.height - client.height
    if (current[0] !== width || current[1] !== height) mainWindow.setMinimumSize(width, height)
  }
  mainWindow.on('resize', fitMinimum)

  mainWindow.once('ready-to-show', () => {
    if (!hideRequested && !isQuitting) mainWindow?.show()
    fitMinimum()
  })
  mainWindow.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    hideLibrary()
  })
  if (process.platform === 'win32') {
    const WM_CLOSE = 0x0010
    const WM_SYSCOMMAND = 0x0112
    const WM_NCLBUTTONUP = 0x00a2
    const SC_CLOSE = 0xf060
    const HTCLOSE = 20
    mainWindow.hookWindowMessage(WM_CLOSE, hideLibrary)
    mainWindow.hookWindowMessage(WM_SYSCOMMAND, (command) => {
      if ((command.readUInt32LE(0) & 0xfff0) === SC_CLOSE) hideLibrary()
    })
    mainWindow.hookWindowMessage(WM_NCLBUTTONUP, (hitTest) => {
      if (hitTest.readUInt32LE(0) === HTCLOSE) hideLibrary()
    })
    const window = mainWindow
    removeNativeCloseHooks = () => {
      if (window.isDestroyed()) return
      for (const message of [WM_CLOSE, WM_SYSCOMMAND, WM_NCLBUTTONUP]) {
        window.unhookWindowMessage(message)
      }
    }
  }
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    if (captureMode) url.hash = 'capture-test'
    void mainWindow.loadURL(url.toString())
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'), captureMode ? { hash: 'capture-test' } : undefined)
  }
}

const hasLock = app.requestSingleInstanceLock()
if (!hasLock) {
  app.quit()
} else {
  app.on('second-instance', openLibrary)
  app.on('before-quit', (event) => {
    if (isQuitting) return
    isQuitting = true
    getAppSpeech()?.beginShutdown?.()
    const phase2Cleanup = disposePhase2?.()
    removeNativeCloseHooks?.()
    fixturePlayer?.stop()
    if (phase2Cleanup || captureTest || getAppSpeech()) {
      event.preventDefault()
      void (async () => {
        try { await Promise.all([phase2Cleanup, captureTest?.stop()]) }
        finally { await getAppSpeech()?.shutdown() }
      })().catch(() => console.error('Local speech shutdown did not finish normally')).finally(() => app.quit())
    }
  })
  app.whenReady().then(async () => {
    try {
      if(await applyProfileReset(app.getPath('userData'))){await session.defaultSession.clearStorageData();await session.defaultSession.clearCache();await completeProfileReset(app.getPath('userData'))}
    }catch{dialog.showErrorBox('Vinxa reset did not finish','Some managed data may already have been removed. Check profile permissions and restart to finish the requested reset. Exported copies outside the profile are unchanged.');app.quit();return}
    try { await applyRequestedEncryption(app.getPath('userData')) }
    catch (error) { dialog.showErrorBox('Vinxa encryption was not completed', error instanceof Error ? error.message : 'Profile encryption failed.') }
    try { installPrivateLogging(app.getPath('userData')) } catch { dialog.showErrorBox('Private logs unavailable','Log setup failed. Check profile permissions; no transcript or keys will be written by the private logger.') }
    try { applySpeechTuning(app.getPath('userData')) }
    catch { dialog.showErrorBox('Saved speech configuration is invalid', 'Startup defaults will be used. Open Tools in the sidebar and save a valid speech configuration.') }
    // Raw pending inference snapshots stay with their managed meeting files,
    // including deletion/EFS coverage; never put private queue audio in Git.
    process.env.VINXA_INFERENCE_SPOOL_ROOT = join(app.getPath('userData'), 'meetings')
    networkGuard.install(session.defaultSession)
    session.defaultSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false))
    session.defaultSession.setPermissionCheckHandler(()=>false)
    app.on('session-created',created=>networkGuard.install(created))
    createTray()
    createMainWindow()
    const store = !captureMode && process.env.VINXA_BACKEND !== 'demo' ? new MeetingStore(app.getPath('userData')) : undefined
    if (mainWindow && new SpeechConnection(app.getPath('userData')).mode === 'offline' && (process.env.VINXA_BACKEND !== 'demo' || (captureMode && process.env.VINXA_CAPTURE_SPEECH === '1'))) {
      void initializeAppSpeech(mainWindow, store && savedNotesSettings(store).speechModel)
    }
    fixturePlayer = new FixturePlayer(
      (segment) => mainWindow?.webContents.send(ipcChannels.transcriptSegment, segment),
      (status) => mainWindow?.webContents.send(ipcChannels.fixtureStatus, status)
    )
    ipcMain.handle(ipcChannels.fixtureCommand, (event, payload: unknown) => {
      if (event.senderFrame !== mainWindow?.webContents.mainFrame) throw new Error('Untrusted sender')
      const command = fixtureCommandSchema.parse(payload)
      if (command === 'play') fixturePlayer?.play()
      else if (command === 'pause') fixturePlayer?.pause()
      else fixturePlayer?.stop()
    })
    mainWindow?.webContents.on('did-start-loading', () => fixturePlayer?.stop())
    app.on('activate', () => {
      if (!hideRequested) openLibrary()
    })
    if (!mainWindow || !tray) throw new Error('Desktop shell was not initialized')
    if (captureMode) {
      tray.setToolTip('Vinxa — Audio diagnostic mode')
      let consentOwner: Parameters<NonNullable<RecordingBackend['bindOwner']>>[0] | undefined
      const diagnostic: RecordingBackend = { mode: 'local',
        bindOwner: owner => { consentOwner = owner },
        onEngine: listener => { listener({ ready: true, message: `Audio diagnostic (${captureMode}). Confirm consent before local test files or capture begin.` }); return () => {} },
        start: async (config, sessionId, events) => {
          if (!consentOwner?.hasConsent(sessionId)) throw new Error('Recording consent is required.')
          const selected = config.microphoneEnabled && config.systemAudioEnabled ? 'both' : config.microphoneEnabled ? 'mic' : 'system'
          captureTest = await startCaptureTest(mainWindow!, selected, { sessionId, hasConsent: id => consentOwner!.hasConsent(id) })
          if (!captureTest) throw new Error('Audio diagnostic could not start; check output files and disk space.')
          events.notice('Diagnostic capture saves local test WAV files and stops automatically after 30 seconds.')
        }, pause: async () => { throw new Error('Use Stop to end an audio diagnostic.') }, resume: async () => {},
        stop: async () => { await captureTest?.stop(); captureTest = undefined }
      }
      disposePhase2 = installPhase2(mainWindow, tray, openLibrary, undefined, diagnostic, true)
    } else {
      disposePhase2 = installPhase2(mainWindow, tray, openLibrary, store)
    }
  }).catch((error: unknown) => {
    console.error('Vinxa startup failed', error)
    app.exit(1)
  })
}

