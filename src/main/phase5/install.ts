import { SpeechConnection } from '../speech-connection'
import { dialog, ipcMain, Notification, safeStorage, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { z } from 'zod'
import { phase5Channel, phase5RequestSchema, phase5ResultSchema } from '../../shared/phase5'
import type { Phase5Result } from '../../shared/phase5'
import type { MeetingStore } from '../db/repository'
import type { SessionController } from '../session-controller'
import { addBookmark, bookmarks } from './data'
import { sendMockCrm } from './crm'
import { clusterMeeting } from './clustering'
import { MeetingDetector } from './detection'
import { encryptionStatus, requestEncryption } from './encryption'
import { saveSpeechTuning, speechTuning } from './speech'
import { installedSpeechModel } from '../sidecar-manager'
import { savedNotesSettings } from '../insights/settings'
import { getAppSpeech } from '../speech-service'
import { NotesSettingsStore } from '../insights/settings'
import { OllamaNotesProvider } from '../insights/ollama'
import { OpenAINotesProvider } from '../insights/openai'
import { answerMeetings } from '../insights/ask'
import { SalesforceConnector } from './salesforce'
import { enterAPIKey } from '../insights/key-dialog'
import type { WorkspaceRequest } from '../../shared/workspace'

export function installPhase5(options: {
  store: MeetingStore; controller: SessionController; library: BrowserWindow;
  openLibrary(): void; requestStart(): void; changed(): void;
  exclusive<T>(id: string, operation: () => Promise<T>, allowNotes?: boolean): Promise<T>
  runBackground<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T>
  workspace?(request:WorkspaceRequest):Promise<Phase5Result>
}) {
  const { store, controller } = options
  let disposed = false
  const pending = new Set<Promise<unknown>>()
  const lifetime = new AbortController()
  const salesforce=new SalesforceConnector(store,safeStorage)
  const detector = new MeetingDetector(() => {
    if (!Notification.isSupported()) return
    const offer = new Notification({ title: 'Possible meeting detected', body: 'A meeting window or browser in-call controls were detected. Click to open Vinxa’s consent flow. Recording has not started.' })
    offer.on('click', () => { if (!disposed) options.requestStart() })
    offer.show()
  }, () => !controller.snapshot().busy && ['idle','completed','error'].includes(controller.getState()))
  if (store.setting('meeting-detection') === 'true') detector.start()

  function bookmark(): void {
    const moment = controller.bookmarkMoment()
    addBookmark(store, moment.id, moment.atMs)
    controller.announce('Bookmark saved at ' + Math.floor(moment.atMs / 1000) + ' seconds. Open Tools in the sidebar to revisit it.')
    options.changed()
  }
  async function request(input: unknown): Promise<Phase5Result> {
    const command = phase5RequestSchema.parse(input)
    switch (command.type) {
      case 'onboarding-status':return {message:'Onboarding availability loaded.',onboardingSuggested:!process.env.VINXA_SMOKE_USER_DATA&&store.setting('onboarding-complete')!=='true'&&store.setting('first-run-complete')!=='true'}
      case 'salesforce-status':return {message:'Salesforce connection status loaded. Stored verification is not a guarantee that a token is still valid.',salesforce:salesforce.view()}
      case 'salesforce-disconnect':salesforce.disconnect();return {message:'Salesforce token removed.',salesforce:salesforce.view()}
      case 'salesforce-configure':{
        if(controller.snapshot().busy||['recording','paused','stopping'].includes(controller.getState()))throw new Error('Finish recording before connecting Salesforce.')
        const token=await enterAPIKey(lifetime.signal)
        if(!token)return {message:'Salesforce connection cancelled.'}
        return {message:'Salesforce field mapping verified and token stored securely. No meeting content was sent.',salesforce:await salesforce.configure(command.value,token)}
      }
      case 'salesforce-send':return options.exclusive(command.id,async()=>{
        const destination=salesforce.view().config
        if(!destination)throw new Error('Configure Salesforce before sending.')
        const confirmation=await dialog.showMessageBox(options.library,{type:'question',message:'Send reviewed decisions and actions to Salesforce?',detail:`Destination: ${destination.origin}; object: ${destination.objectName}; parent lookup: ${destination.parentField}; parent record: ${command.recordId}. Only reviewed decisions/actions and the meeting title are sent. Audio and transcript are excluded. Repeated sends update the same external-ID record.`,buttons:['Cancel','Send to Salesforce'],defaultId:0,cancelId:0})
        if(confirmation.response!==1)return {message:'Salesforce delivery cancelled.'}
        await salesforce.send(command.id,command.recordId,destination);options.changed();return {message:'Salesforce upsert acknowledged. Decisions/actions attached through the configured parent lookup.'}
      })
      case 'workspace':
        if(!options.workspace)throw new Error('Workspace management is unavailable in this profile.')
        return options.workspace(command.request)
      case 'overview': return { message: 'Meeting tools are available from the workspace sidebar.',
        meetings: store.list().meetings.map(({ id, title }) => ({ id, title })), detecting: store.setting('meeting-detection') === 'true',
        encryption: await encryptionStatus(store.userData), speech: speechTuning(store.userData),
        speechRuntime: getAppSpeech()?.configuration,
        speechConnection: new SpeechConnection(store.userData).view(controller.snapshot().mode === 'online' ? 'online' : 'offline') }
      case 'bookmark': bookmark(); return { message: 'Bookmark saved.' }
      case 'detail': return { message: '', bookmarks: bookmarks(store, command.id),
        crm: z.array(z.object({ recordId: z.string(), endpoint: z.string(), status: z.string(), sentAt: z.number().nullable() }))
          .parse(store.db.prepare('SELECT recordId,endpoint,status,sentAt FROM crm_deliveries WHERE meetingId=?').all(command.id)) }
      case 'remove-bookmark':
        store.db.prepare('DELETE FROM bookmarks WHERE id=?').run(command.id); options.changed(); return { message: 'Bookmark removed.' }
      case 'open-passage': {
        const detail = store.get(command.id)
        const ordered = detail.transcript
        const segment = command.segmentId ? ordered.find(s => s.id === command.segmentId && s.startMs === command.atMs) : ordered.find(s => s.startMs <= command.atMs && s.endMs >= command.atMs)
        if (!segment) return {message:`Bookmark retained at ${Math.floor(command.atMs/1000)}s. No finalized speech covers this exact moment; no nearby transcript was substituted.`}
        options.openLibrary()
        options.library.webContents.send('phase5:passage', { meetingId: command.id, segmentId: segment.id, atMs: segment.startMs,
          category: 'Transcript', targetId: segment.id, title: detail.meeting.title, text: segment.text, snippet: segment.text,
          source: segment.source, speaker: segment.speakerId ?? detail.speakers[segment.source] })
        return { message: 'Opened saved transcript passage.' }
      }
      case 'crm':
        await options.exclusive(command.id, async () => {
          const response = await dialog.showMessageBox(options.library, { type: 'question', title: 'Send to local mock CRM?',
            message: 'Send this meeting’s decisions and actions to ' + command.endpoint + '?',
            detail: 'This local demo receives notes, owners and due dates. It does not receive the transcript or audio.',
            buttons: ['Cancel', 'Send'], defaultId: 0, cancelId: 0 })
          if (response.response !== 1) return
          await sendMockCrm(store, command.id, command.endpoint, command.recordId)
        })
        return { message: 'Delivery operation finished. Refresh the session status to check whether it was sent.' }
      case 'detect':
        store.setSetting('meeting-detection', String(command.enabled))
        if (command.enabled) detector.start(); else detector.stop()
        return { message: command.enabled ? 'Native call-window and accessible browser in-call hints enabled. Detection can miss calls and never bypasses consent.' : 'Meeting detection disabled.', detecting: command.enabled }
      case 'encryption': {
        if (controller.snapshot().busy || ['recording','paused','stopping','processing'].includes(controller.getState())) throw new Error('Finish recording before requesting encryption.')
        const result = await dialog.showMessageBox(options.library, { type: 'warning', title: 'Enable Windows EFS?',
          message: 'Encrypt the Vinxa profile on the next launch?', detail: 'Requires a Windows edition and NTFS drive supporting EFS. Windows manages the encryption keys. Back up your EFS certificate with cipher /x. Losing the Windows key can make recordings unrecoverable. Exports outside the profile are not covered.',
          buttons: ['Cancel', 'Enable on next launch'], defaultId: 0, cancelId: 0 })
        if (result.response !== 1) return { message: 'Encryption request cancelled.' }
        requestEncryption(store.userData)
        return { message: 'Quit using the tray, then reopen Vinxa. Check encryption status here after restart.' }
      }
      case 'cluster': {
        const count = await options.exclusive(command.id, () => clusterMeeting(store, command.id, lifetime.signal))
        options.changed()
        return { message: 'Speaker refinement finished for ' + count + ' transcript segments. Review speaker labels in the Transcript tab. Existing notes are unchanged; regenerate them if needed.' }
      }
      case 'ask': {
        const settings = new NotesSettingsStore(store, safeStorage), config = settings.get()
        const provider = config.provider === 'openai'
          ? new OpenAINotesProvider(config.openaiModel, () => settings.key(), () => {const latest = settings.get(); return latest.cloudEnabled && latest.provider === 'openai'}, config.timeoutSeconds * 1000)
          : new OllamaNotesProvider(config.ollamaModel, config.timeoutSeconds * 1000)
        return options.runBackground(signal => answerMeetings(store, command, provider, AbortSignal.any([signal, lifetime.signal])))
      }
      case 'open-link': {
        const url = new URL(command.url)
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Only ordinary HTTP or HTTPS links can be opened.')
        const result = await dialog.showMessageBox(options.library, {type:'question', title:'Open external link?', message:'Open this address in your browser?', detail:url.href, buttons:['Cancel','Open link'], defaultId:0, cancelId:0, noLink:true})
        if (result.response === 1) await shell.openExternal(url.href)
        return {message: result.response === 1 ? 'Opened link in your browser.' : 'Link opening cancelled.'}
      }
      case 'deepgram-key-page':
        await shell.openExternal('https://console.deepgram.com/'); return {message:'Opened Deepgram. Create an API key in your project, then return to Transcription settings.'}
      case 'speech-connection': {
        if (controller.snapshot().busy || !['idle','completed','error','interrupted'].includes(controller.getState())) throw new Error('Finish or cancel the current recording before changing speech mode.')
        const speechConnection = new SpeechConnection(store.userData).save(command.value, controller.snapshot().mode === 'online' ? 'online' : 'offline')
        return { message: 'Speech mode saved. Quit Vinxa from the tray and reopen to apply it.', speechConnection }
      }
      case 'speech':
        for (const model of new SpeechConnection(store.userData).mode === 'online' ? [] : command.value.twoStage ? ['base', 'small'] : [command.value.model]) {
          if (!installedSpeechModel(process.resourcesPath, model)) throw new Error(`Download the ${model} speech model locally before selecting this configuration.`)
        }
        saveSpeechTuning(store.userData, command.value)
        // Keep existing model settings and startup tuning aligned.
        const saved = savedNotesSettings(store)
        store.setSetting('notes', JSON.stringify({ ...saved, speechModel: command.value.model }))
        return { message: 'Speech configuration saved. Quit and reopen Vinxa to apply it. Benchmark before choosing it for a demo.', speech: command.value }
    }
  }
  ipcMain.handle(phase5Channel, (event, input: unknown) => {
    if (disposed || options.library.isDestroyed() || options.library.webContents.mainFrame !== event.senderFrame) throw new Error('Untrusted tools request.')
    const work = request(input).then(value => phase5ResultSchema.parse(value))
    pending.add(work)
    void work.finally(() => pending.delete(work)).catch(() => undefined)
    return work
  })
  return { bookmark, async close() {
    disposed = true
    lifetime.abort()
    detector.close()
    ipcMain.removeHandler(phase5Channel)
    await Promise.allSettled(pending)
  } }
}
