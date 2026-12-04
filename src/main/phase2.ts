import { browserTab } from './audio/browser-tab'
import { installLocalTeam } from './local-team'
import { enableMicrophoneDiscovery } from './audio/microphone-discovery'
import { openTabBrowser } from './audio/tab-browser'
import { tabBrowserSchema } from '../shared/meeting-audio'
import { SpeechConnection } from './speech-connection'
import { createDeepgramBackend } from './deepgram-backend'
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, powerMonitor } from 'electron'
import { PowerSafety } from './power-safety'
import { SoakMonitor } from './soak-monitor'
import type { Tray } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  announcement, onlineAnnouncement, defaultHotkeys, demoAnnouncement, hotkeysSchema,
  overlayDragSchema, phase2Channels, phase2CommandSchema, recordingConsentTitle, recordingConsentBody
} from '../shared/phase2'
import type { Hotkeys, Phase2Command, Phase2Snapshot, RecordingBackend, RecordingEngine } from '../shared/phase2'
import { SessionController } from './session-controller'
import { saveConsent } from './consent-log'
import { RecordingConsentPrompt } from './recording-consent'
import { aiProviderLabels, type AISelection } from '../shared/ai-provider'
import { ShortcutBindings } from './hotkeys'
import { createDemoBackend } from './demo-backend'
import { createSpeechBackend } from './speech-backend'
import type { MeetingStore } from './db/repository'
import { SettingsManager, preparedSetting, useSettingsManager } from './settings-manager'
import { SwitchableBackend } from './switchable-backend'
import { registerLiveSpeech } from './live-speech-settings'
import { appearanceSchema } from '../shared/runtime-settings'
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { installMeetings } from './meetings'
import { installPhase5 } from './phase5/install'
import { discoverMeetingAudio, launchMeetingBrowser } from './audio/meeting-targets'
import { meetingAudioStatus, subscribeMeetingAudio } from './audio/meeting-audio-state'
import { meetingAudioChannels, meetingBrowserRequestSchema } from '../shared/meeting-audio'
import { vinxaMicrophone } from './audio/microphone-state'
import { microphoneMuteHotkey } from '../shared/microphone'

function statusIcon(red: number, green: number, blue: number): Electron.NativeImage {
  const size = 16
  const bitmap = Buffer.alloc(size * size * 4)
  for (let vertical = 0; vertical < size; vertical += 1) {
    for (let horizontal = 0; horizontal < size; horizontal += 1) {
      if (Math.hypot(horizontal - 7.5, vertical - 7.5) > 6.5) continue
      const offset = (vertical * size + horizontal) * 4
      bitmap.set([blue, green, red, 255], offset)
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width: size, height: size })
}

export function installPhase2(
  library: BrowserWindow,
  tray: Tray,
  openLibrary: () => void,
  store?: MeetingStore,
  backend: RecordingBackend = process.env.VINXA_BACKEND === 'demo' ? createDemoBackend() : new SpeechConnection(app.getPath('userData')).mode === 'online' ? createDeepgramBackend(library) : createSpeechBackend(library),
  offerOnReady = false
): () => Promise<void> {
  let overlay: BrowserWindow | undefined
  let setup: BrowserWindow | undefined
  let bookmarkShortcut = false
  let disposed = false
  let ready = false
  let revision = 0
  let pendingPublish: ReturnType<typeof setImmediate> | undefined
  let nativeStatus = ''
  let menuStatus = ''
  let lastSessionState = 'idle'
  const windowStatus = new WeakMap<BrowserWindow, string>()
  let expandedHeight = 500
  let collapsed = false
  let opacity = 0.95
  let hotkeys: Hotkeys = { ...defaultHotkeys }
  let hotkeyErrors: string[] = []
  let commandError: string | null = null
  let engine: RecordingEngine = { ready: backend.mode === 'demo', message: backend.mode === 'demo'
    ? 'Written sample transcript. No audio is captured.' : 'Loading local speech…' }
  let overlayWanted = false
  let overlayLoaded = false
  let dragOrigin: { cursorX: number; cursorY: number; windowX: number; windowY: number } | undefined
  const userData = app.getPath('userData')
  const settingsFile = join(userData, 'phase2-hotkeys.json')
  let microphoneDisclosure = store?.setting('aud01-disclosure-seen') !== 'true'
  const idleIcon = nativeImage.createFromPath(app.isPackaged
    ? join(process.resourcesPath, 'tray.ico')
    : join(app.getAppPath(), 'resources', 'tray.ico'))
  const redIcon = statusIcon(239, 68, 68)
  const amberIcon = statusIcon(245, 158, 11)
  let theme: 'light' | 'dark' | 'system' = 'light'
  const preferencesFile = join(userData, 'appearance.json')
  try { const value = z.object({ theme: appearanceSchema, opacity: z.number().min(.5).max(1) }).parse(JSON.parse(readFileSync(preferencesFile, 'utf8'))); theme = value.theme; opacity = value.opacity } catch { /* Defaults if unavailable. */ }
  const settings = new SettingsManager(() => controller.snapshot().busy || ['awaiting-consent', 'recording', 'paused', 'stopping', 'processing'].includes(controller.getState()), publish)
  useSettingsManager(settings)
  const routing = new SwitchableBackend(backend)
  const meetings = store ? installMeetings(library, routing, store, id => controller.forgetDeletedMeeting(id)) : undefined
  const controller: SessionController = new SessionController(meetings?.backend ?? routing, record => saveConsent(userData,record))
  const disposeLocalTeam = installLocalTeam(library, userData, controller, store)
  const consentPrompt = new RecordingConsentPrompt(controller, async config => {
    if (!setup || setup.isDestroyed()) return false
    const sources = [config.microphoneEnabled && 'microphone', config.systemAudioEnabled &&
      (config.captureMode === 'tab' ? 'one browser tab' : config.captureMode === 'meeting' ? 'selected app audio' : 'all system audio')].filter(Boolean).join(' + ')
    let notes = ''
    try { notes = ' Notes: ' + aiProviderLabels[settings.read<AISelection>('ai').provider] + '.' } catch { /* Generic consent copy remains available. */ }
    const result = await dialog.showMessageBox(setup, {
      type: 'question', title: recordingConsentTitle, message: recordingConsentTitle,
      detail: `Audio sources: ${sources}.${notes}${routing.mode === 'online' ? ' Speech: cloud (Deepgram).' : ''}\n\n${recordingConsentBody}`,
      buttons: ['Cancel', 'Agree and Start Recording'], defaultId: 0, cancelId: 0, noLink: true
    })
    return result.response === 1
  })
  const phase5 = store && meetings ? installPhase5({ store, controller, library,
    workspace:request=>meetings.workspace(request,snapshot()),
    storage:meetings.storage,
    openLibrary, requestStart: () => run({ type: 'start' }), changed: meetings.changed, exclusive: meetings.exclusive,
    runBackground: operation => meetings.runBackground(operation) }) : undefined
  const powerSafety=store&&!process.env.VINXA_SMOKE_USER_DATA?new PowerSafety(powerMonitor,{
    active:()=>['recording','paused'].includes(controller.getState()),
    stopAndMark:async()=>{
      const id=controller.snapshot().sessionId
      await controller.stop()
      if(id){store.recording(id,'interrupted',Date.now(),'Laptop suspended during recording. Recover this meeting before notes.');store.notesStatus(id,'pending','Sleep interrupted recording. Recover saved audio and transcript in Library.');meetings?.changed()}
    },
    notice:message=>controller.announce(message),
    offerNewRecording:async()=>{
      if(disposed)return
      const choice=await dialog.showMessageBox(library,{type:'info',message:'Recording stopped for sleep.',detail:'The previous meeting is saved as interrupted for recovery. Continue as a new recording segment only after consent.',buttons:['Open workspace','New recording','Later'],defaultId:0,cancelId:2})
      if(disposed)return
      if(choice.response===0)openLibrary()
      if(choice.response===1)await run({type:'start'})
    }
  }):undefined
  powerSafety?.start()
  const soak=new SoakMonitor(userData,()=>{const value=controller.snapshot();return {recording:value.state,engineReady:engine.ready,segments:value.segments.length}},message=>controller.announce(message))
  try{soak.startIfRequested()}catch{controller.announce('Numeric soak telemetry could not start. Check profile log permissions; recording controls remain available.')}
  const shortcuts = new ShortcutBindings(globalShortcut, (action) => {
    const commands: Record<keyof Hotkeys, Phase2Command> = {
      start: { type: 'start' }, pause: { type: 'pause-resume' }, stop: { type: 'stop' }
    }
    run(commands[action])
  })

  async function persistAppearance(): Promise<void> {
    const temporary = preferencesFile + '.tmp'
    await writeFile(temporary, JSON.stringify({ theme, opacity }), 'utf8'); await rename(temporary, preferencesFile)
  }
  settings.register('appearance', { schema: appearanceSchema, mode: 'immediate', owners: ['renderer windows'], read: () => theme,
    prepare: (value, previous) => preparedSetting(() => { theme = value }, () => { theme = previous }), persist: persistAppearance })
  settings.register('opacity', { schema: z.number().min(.5).max(1), mode: 'immediate', owners: ['overlay'], read: () => opacity,
    prepare: (value, previous) => preparedSetting(() => { overlay?.setOpacity(value); opacity = value }, () => { overlay?.setOpacity(previous); opacity = previous }), persist: persistAppearance })
  settings.register('hotkeys', { schema: hotkeysSchema, mode: 'immediate', owners: ['globalShortcut'], read: () => hotkeys,
    prepare: value => {
      if (phase5 && Object.values(value).some(v => v.toUpperCase() === 'CTRL+ALT+B')) throw new Error('Ctrl+Alt+B is reserved for bookmarks.')
      const binding = shortcuts.prepare(value), previous = hotkeys
      return preparedSetting(() => { binding.commit(); hotkeys = value; hotkeyErrors = [] }, () => { binding.rollback(); hotkeys = previous }, binding.release, binding.discard)
    }, persist: async value => {
      const temporary = settingsFile + '.tmp'
      await writeFile(temporary, JSON.stringify(value, null, 2), 'utf8'); await rename(temporary, settingsFile)
    } })
  if (store) registerLiveSpeech(settings, library, routing, () => controller.refreshMode())

  function windows(): BrowserWindow[] {
    return [library, overlay, setup].filter((window): window is BrowserWindow => Boolean(window && !window.isDestroyed()))
  }

  function snapshot(): Phase2Snapshot {
    const session = controller.snapshot()
    return {
      ...session, error: session.error ?? commandError, busy: session.busy || settings.busy,
      revision, ready, hotkeys: { ...hotkeys }, activeHotkeys: shortcuts.active(),
      hotkeyErrors: [...hotkeyErrors], collapsed, opacity, engine, meetingAudio: meetingAudioStatus(),
      microphone: vinxaMicrophone.snapshot(), microphoneDisclosure, runtimeSettings: settings.snapshot(theme),
      overlayFullscreen: !!overlay && !overlay.isDestroyed() && overlay.isFullScreen()
    }
  }

  function publish(): void {
    if (disposed || pendingPublish) return
    // PCM acknowledgements must not wait for native menu/icon updates or a
    // structured clone of the transcript. Coalesce changes in the next turn.
    pendingPublish = setImmediate(() => { pendingPublish = undefined; publishNow() })
  }

  function publishNow(): void {
    if (disposed) return
    revision += 1
    const value = snapshot()
    const active = value.state === 'recording' || value.state === 'paused'
    const capturing = value.state === 'recording' || value.state === 'stopping'
    const badge = value.state === 'paused' ? amberIcon : capturing ? redIcon : null
    const status = `${value.mode}: ${value.state}`
    if (nativeStatus !== status) {
      nativeStatus = status
      tray.setImage(badge ?? idleIcon)
      tray.setToolTip(`Vinxa ${value.mode === 'demo' ? 'Demo ' : ''}— ${value.state}${bookmarkShortcut ? ' · Bookmark Ctrl+Alt+B' : ''}`)
    }
    for (const window of windows()) {
      if (windowStatus.get(window) !== status) {
        windowStatus.set(window, status)
        window.setOverlayIcon(badge, status)
      }
      if (!window.webContents.isDestroyed()) window.webContents.send(phase2Channels.changed, value)
    }
    const nextMenuStatus = JSON.stringify([ready, engine.ready, engine.captureWhilePreparing, value.busy, value.state, value.microphone])
    if (menuStatus === nextMenuStatus) return
    menuStatus = nextMenuStatus
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: value.microphone?.micMuted || value.microphone?.blocked ? 'Unmute Vinxa Microphone' : 'Mute Vinxa Microphone',
        click: () => run({ type: 'toggle-microphone-mute' }) },
      { label: 'Start', enabled: ready && (engine.ready || !!engine.captureWhilePreparing) && !value.busy && ['idle', 'completed', 'error'].includes(value.state), click: () => run({ type: 'start' }) },
      { label: value.state === 'paused' ? 'Resume' : 'Pause', enabled: active && !value.busy, click: () => run({ type: 'pause-resume' }) },
      { label: 'Stop', enabled: ready && (active || value.state === 'awaiting-consent'), click: () => run({ type: 'stop' }) },
      { label: 'Bookmark moment (Ctrl+Alt+B)', enabled: Boolean(phase5) && value.state === 'recording' && !value.busy, click: bookmark },
      { type: 'separator' },
      { label: 'Show Overlay', enabled: ready, click: () => run({ type: 'show-overlay' }) },
      { label: 'Open Library / Settings', click: openLibrary },
      { label: 'Tools', enabled: Boolean(phase5), click: showTools },
      { label: 'Quit', click: () => app.quit() }
    ]))
  }

  function bookmark(): void {
    try { phase5?.bookmark(); commandError = null }
    catch (error) { commandError = error instanceof Error ? error.message : 'Bookmark could not be saved.' }
    publish()
  }
  function showTools(): void {
    if (!phase5 || disposed) return
    openLibrary()
    library.webContents.send('phase5:open-tools')
  }

  function createWindow(route: string, options: Electron.BrowserWindowConstructorOptions): BrowserWindow {
    const window = new BrowserWindow({
      show: false, backgroundColor: '#F5F5F0', ...options,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: join(__dirname, '../preload/index.js') }
    })
    window.on('page-title-updated', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    const loading = process.env.ELECTRON_RENDERER_URL
      ? window.loadURL((() => {
          const url = new URL(process.env.ELECTRON_RENDERER_URL)
          url.hash = route
          return url.toString()
        })())
      : window.loadFile(join(__dirname, '../renderer/index.html'), { hash: route })
    void loading.catch(() => {
      if (disposed) return
      commandError = `The ${route} window could not load. Restart Vinxa.`
      publish()
    })
    return window
  }

  function overlaySize(): void {
    if (!overlay || overlay.isDestroyed()) return
    if (overlay.isFullScreen()) { overlay.setFullScreen(false); return }
    if (overlay.isMaximized()) overlay.unmaximize()
    const content = overlay.getContentBounds()
    // Minimum size uses window coordinates; setContentSize requests the usable
    // client area. Do not add a measured title-bar delta to the minimum: Windows
    // converts native constraints separately, which can prevent shrinking.
    overlay.setMinimumSize(440, collapsed ? 180 : 360)
    overlay.setContentSize(Math.max(440, content.width), collapsed ? 180 : expandedHeight)
  }

  function rememberExpandedHeight(): void {
    if (!overlay || overlay.isDestroyed()) return
    const bounds = overlay.getBounds()
    const content = overlay.getContentBounds()
    expandedHeight = Math.max(360, overlay.getNormalBounds().height - (bounds.height - content.height))
  }

  function showOverlay(): void {
    overlayWanted = true
    if (overlay && !overlay.isDestroyed()) {
      if (overlayLoaded) {
        if (overlay.isMinimized()) overlay.restore()
        overlay.show()
      }
      return
    }
    overlayLoaded = false
    overlay = createWindow('overlay', {
      title: 'Vinxa Transcript', width: 600, height: collapsed ? 180 : expandedHeight, useContentSize: true,
      minWidth: 440, minHeight: collapsed ? 180 : 360,
      frame: true, titleBarStyle: 'default', autoHideMenuBar: true, icon: idleIcon,
      alwaysOnTop: true, resizable: true, minimizable: true, maximizable: true, closable: true, fullscreenable: true
    })
    overlay.setOpacity(opacity)
    overlay.once('ready-to-show', () => {
      overlayLoaded = true
      if (!disposed && overlayWanted) {
        overlaySize()
        overlay?.show()
        publish()
      }
    })
    overlay.on('close', (event) => {
      if (disposed) return
      event.preventDefault()
      overlayWanted = false
      overlay?.hide()
    })
    overlay.on('maximize', () => {
      if (collapsed) {
        collapsed = false
        publish()
      }
    })
    overlay.on('unmaximize', () => {
      setImmediate(() => {
        if (overlay && !overlay.isDestroyed() && !collapsed && overlay.getContentBounds().height < 360) overlaySize()
      })
    })
    overlay.on('enter-full-screen', publish)
    overlay.on('leave-full-screen', () => { overlaySize(); publish() })
    overlay.on('minimize', () => { dragOrigin = undefined })
    overlay.on('hide', () => { dragOrigin = undefined })
    overlay.on('closed', () => { overlay = undefined; overlayLoaded = false; dragOrigin = undefined })
  }

  function showSetup(): void {
    openLibrary()
    if (setup && !setup.isDestroyed()) { if (setup.isMinimized()) setup.restore(); setup.show(); setup.focus(); return }
    setup = createWindow('setup', {
      title: 'Vinxa — Setup and Consent', width: 660, height: Math.min(860, screen.getPrimaryDisplay().workAreaSize.height - 30),
      minWidth: 500, minHeight: 440, alwaysOnTop: true, parent: library, modal: true, frame: true,
      titleBarStyle: 'default', autoHideMenuBar: true
    })
    enableMicrophoneDiscovery(setup, () => !disposed && controller.getState() === 'awaiting-consent')
    setup.once('ready-to-show', () => {
      if (!disposed && controller.snapshot().state === 'awaiting-consent') { setup?.show(); setup?.focus() }
    })
    setup.on('closed', () => { setup = undefined; controller.cancel() })
  }

  async function execute(command: Phase2Command): Promise<void> {
    if (disposed) return
    if (!ready) throw new Error('Settings are loading. Try again in a moment.')
    commandError = null
    try {
      switch (command.type) {
        case 'toggle-microphone-mute': await vinxaMicrophone.toggleMicMuted(); break
        case 'ack-mic-disclosure':
          store?.setSetting('aud01-disclosure-seen', 'true'); microphoneDisclosure = false; break
        case 'appearance': await settings.change('appearance', command.value); break
        case 'retry-setting': await settings.retry(command.key); break
        case 'start':
          if (settings.busy) throw new Error('Settings are applying. Try again when they finish.')
          if (!engine.ready && !engine.captureWhilePreparing) throw new Error(engine.message)
          if (controller.requestStart()) showSetup()
          else if (['recording', 'paused'].includes(controller.snapshot().state)) showOverlay()
          break
        case 'confirm':
          if (settings.busy) throw new Error('Settings are applying. Try again when they finish.')
          if (!engine.ready && !engine.captureWhilePreparing) throw new Error(engine.message)
          await controller.confirm(command.config, command.consent, command.consentToken)
          if (disposed) return
          if (['recording', 'paused'].includes(controller.snapshot().state)) { setup?.close(); showOverlay() }
          break
        case 'cancel': controller.cancel(); setup?.close(); break
        case 'pause-resume': await controller.pauseResume(); break
        case 'select-microphone': await controller.selectMicrophone(command.deviceId); break
        case 'stop':
          await controller.stop()
          if (controller.snapshot().state === 'idle') setup?.close()
          break
        case 'show-overlay': showOverlay(); break
        case 'overlay-window':
          if (overlay && !overlay.isDestroyed()) {
            if (command.action === 'minimize') overlay.minimize()
            else if (command.action === 'close') { overlayWanted = false; overlay.hide() }
            else {
              if (!overlay.isFullScreen()) collapsed = false
              overlay.setFullScreen(!overlay.isFullScreen())
            }
          }
          break
        case 'open-library': openLibrary(); break
        case 'collapse':
          if (!collapsed) rememberExpandedHeight()
          collapsed = !collapsed
          showOverlay()
          overlaySize()
          break
        case 'opacity': await settings.change('opacity', command.value); break
        case 'copy-lines':
          clipboard.writeText(controller.snapshot().segments.filter((segment) => segment.isFinal).slice(-10)
            .map((segment) => `${segment.source === 'mic' ? 'You' : 'Remote'}: ${segment.text}`).join('\n'))
          break
        case 'copy-announcement':
          clipboard.writeText(routing.mode === 'demo' ? demoAnnouncement : routing.mode === 'online' ? onlineAnnouncement : announcement)
          controller.markAnnouncementCopied()
          break
        case 'hotkeys': await settings.change('hotkeys', command.value); break
      }
    } catch (error) {
      commandError = error instanceof Error ? error.message : 'The operation could not be completed.'
      throw error
    } finally { publish() }
  }

  function run(command: Phase2Command): void {
    void execute(command).catch(() => undefined)
  }

  function trusted(event: Electron.IpcMainInvokeEvent): void {
    if (!windows().some((window) => window.webContents.mainFrame === event.senderFrame)) throw new Error('Untrusted sender')
  }

  ipcMain.handle(phase2Channels.snapshot, (event) => { trusted(event); return snapshot() })
  const onOverlayDrag = (event: Electron.IpcMainEvent, payload: unknown): void => {
    if (disposed || !overlay || overlay.isDestroyed() || event.senderFrame !== overlay.webContents.mainFrame) return
    const result = overlayDragSchema.safeParse(payload)
    if (!result.success) return
    if (result.data === 'end') { dragOrigin = undefined; return }
    if (overlay.isMaximized() || overlay.isFullScreen()) { dragOrigin = undefined; return }
    const cursor = screen.getCursorScreenPoint()
    if (result.data === 'start') {
      const bounds = overlay.getBounds()
      dragOrigin = { cursorX: cursor.x, cursorY: cursor.y, windowX: bounds.x, windowY: bounds.y }
    } else if (dragOrigin) {
      overlay.setPosition(
        Math.round(dragOrigin.windowX + cursor.x - dragOrigin.cursorX),
        Math.round(dragOrigin.windowY + cursor.y - dragOrigin.cursorY)
      )
    }
  }
  ipcMain.on(phase2Channels.overlayDrag, onOverlayDrag)
  ipcMain.handle(phase2Channels.command, async (event, payload: unknown) => {
    trusted(event)
    const command = phase2CommandSchema.parse(payload)
    if (command.type === 'overlay-window' && event.senderFrame !== overlay?.webContents.mainFrame) throw new Error('Overlay controls must come from the overlay.')
    if (['consent-ack', 'confirm', 'cancel', 'copy-announcement'].includes(command.type) && event.senderFrame !== setup?.webContents.mainFrame) {
      throw new Error('This action must come from the consent window.')
    }
    if (command.type === 'consent-ack') {
      const parent = setup!, request = controller.snapshot().consentRequest
      const grant = await consentPrompt.acknowledge(command.config, command.consent)
      if (disposed || parent.isDestroyed() || event.senderFrame !== parent.webContents.mainFrame) {
        if (controller.snapshot().consentRequest === request) controller.cancel()
        return null
      }
      if (!grant && setup === parent && controller.snapshot().consentRequest === request) parent.close()
      return grant
    }
    return execute(command)
  })
  const unsubscribe = controller.subscribe(() => {
    const state = controller.getState()
    if (state === 'recording' && lastSessionState === 'awaiting-consent') showOverlay()
    lastSessionState = state
    if (['idle', 'completed', 'error', 'interrupted'].includes(state) && !controller.snapshot().busy) void settings.flush()
    publish()
  })
  const unsubscribeEngine = routing.onEngine?.((value) => { engine = value; publish() })
  const unsubscribeMeetingAudio = subscribeMeetingAudio(publish)
  let lastMicEpoch = vinxaMicrophone.snapshot().epoch
  const unsubscribeMicrophone = vinxaMicrophone.subscribe(() => {
    const state = vinxaMicrophone.snapshot()
    if (state.epoch !== lastMicEpoch) { lastMicEpoch = state.epoch; controller.discardMicrophonePartials() }
    publish()
  })
  const authorizeMeetingAudio = (event: Electron.IpcMainInvokeEvent): void => {
    if (!windows().some(window => window.webContents.mainFrame === event.senderFrame)) throw new Error('Untrusted meeting audio sender.')
  }
  ipcMain.handle(meetingAudioChannels.discover, async event => {
    authorizeMeetingAudio(event)
    const tabConnection = await browserTab.connection()
    try { return { ...await discoverMeetingAudio(), tabConnection } }
    catch { return { supported: false, reason: 'App discovery unavailable. All system audio and browser tabs are available.', candidates: [], tabConnection } }
  })
  ipcMain.handle(meetingAudioChannels.openTab, async (event, value: unknown) => {
    authorizeMeetingAudio(event)
    await openTabBrowser(tabBrowserSchema.parse(value))
  })
  ipcMain.handle(meetingAudioChannels.launch, async (event, payload: unknown) => {
    authorizeMeetingAudio(event)
    if (controller.getState() !== 'awaiting-consent') throw new Error('Open Recording Setup before launching a meeting browser.')
    const request = meetingBrowserRequestSchema.parse(payload)
    return launchMeetingBrowser(request.browser, request.url)
  })

  void (async () => {
    try {
      hotkeys = hotkeysSchema.parse(JSON.parse(await readFile(settingsFile, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') hotkeyErrors.push('Saved hotkeys were invalid. Defaults are being used.')
    }
    if (disposed) return
    if (phase5) {
      if (!Object.values(hotkeys).some(v => v.toUpperCase() === 'CTRL+ALT+B')) bookmarkShortcut = globalShortcut.register('Ctrl+Alt+B', bookmark)
      if (!bookmarkShortcut) hotkeyErrors.push('Bookmark shortcut Ctrl+Alt+B is unavailable. Use Bookmark moment in the tray menu.')
      nativeStatus = ''
    }
    try { shortcuts.apply(hotkeys) } catch (error) {
      hotkeyErrors.push(error instanceof Error ? error.message : 'Hotkeys could not be registered. Use the tray menu.')
    }
    if (!shortcuts.registerIndependent(microphoneMuteHotkey, () => run({ type: 'toggle-microphone-mute' }))) {
      const message = `${microphoneMuteHotkey} is unavailable for Vinxa Microphone mute. Use the overlay or tray control.`
      console.warn(message); hotkeyErrors.push(message); controller.announce(message)
    }
    ready = true
    publish()
    if (offerOnReady) run({ type: 'start' })
    if (store && !store.setting('first-run-complete') && !process.env.VINXA_SMOKE_USER_DATA) {
      void dialog.showMessageBox(library, { type: 'info', title: 'Welcome to Vinxa', message: 'Start a meeting from the dashboard or tray.',
        detail: 'Open Help in the sidebar for the onboarding guide and FAQ. Confirm participant consent before capture. Meeting-app mute does not mute Vinxa. Pause suspends capture; Stop saves it. Closing the overlay only hides it. Open Library or Tools from the sidebar. Ctrl+Alt+B bookmarks a moment while recording.', buttons: ['Got it'] })
        .then(() => { if (!disposed) store.setSetting('first-run-complete', 'true') }).catch(() => undefined)
    }
  })()
  publish()

  return async () => {
    disposed = true
    powerSafety?.close()
    soak.close()
    if (pendingPublish) clearImmediate(pendingPublish)
    dragOrigin = undefined
    unsubscribe()
    disposeLocalTeam()
    unsubscribeEngine?.()
    unsubscribeMeetingAudio()
    unsubscribeMicrophone()
    browserTab.close()
    ipcMain.removeHandler(meetingAudioChannels.openTab)
    ipcMain.removeHandler(meetingAudioChannels.discover)
    ipcMain.removeHandler(meetingAudioChannels.launch)
    shortcuts.dispose()
    if (bookmarkShortcut) globalShortcut.unregister('Ctrl+Alt+B')
    try { await controller.dispose() }
    finally {
      routing.dispose()
      ipcMain.removeHandler(phase2Channels.command)
      ipcMain.removeHandler(phase2Channels.snapshot)
      ipcMain.removeListener(phase2Channels.overlayDrag, onOverlayDrag)
      meetings?.beginShutdown()
      await phase5?.close()
      await meetings?.close()
    }
  }
}
