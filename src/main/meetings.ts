import { ipcMain, safeStorage, dialog, app, shell } from 'electron'
import { withDiarization } from './diarization/backend'
import { DiarizationStore } from './diarization/store'
import { refineSpeakers } from './diarization/refine'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { ipcChannels } from '../shared/ipc-channels'
import { meetingCommandSchema, meetingIdSchema } from '../shared/meetings'
import type { RecordingBackend } from '../shared/phase2'
import type { MeetingStore } from './db/repository'
import { NotesSettingsStore } from './insights/settings'
import { MeetingNotesService } from './insights/meeting-notes'
import { withMeetingPersistence } from './persistent-recording-backend'
import { searchMeetings } from './db/search'
import { searchQuerySchema, exportRequestSchema } from '../shared/phase4'
import { exportMeeting } from './export/save'
import { deleteMeeting, deletionPending, assertMeetingIdle } from './delete-meeting'
import { networkGuard } from './network-guard'
import { NotesQueue } from './insights/queue'
import { markInterrupted,recoverMeeting } from './recovery'
import { installedSpeechModel } from './sidecar-manager'
import { settingsUpdateSchema } from '../shared/meetings'
import { DiskSpace } from './disk-space'
import { AIProcessingOrchestrator } from './insights/ai-orchestrator'
import { AIProviderConfiguration } from './insights/ai-configuration'
import { enterAPIKey } from './insights/key-dialog'
import { aiProviderChannel, aiConfigurationCommandSchema } from '../shared/ai-provider'
import { withRecordingPriority } from './insights/recording-priority'
import { editIntelligence, reviewIntelligence, undoIntelligence } from './db/intelligence'
import { MeetingRefinement } from './refinement'
import { runRefinementWorker } from './refinement-worker'
import { getAppSpeech } from './speech-service'
import { finishSpeakers } from './postprocess'
import { refinementSettings } from './phase5/speech'
import { WorkspaceService } from './workspace'
import type { WorkspaceRequest } from '../shared/workspace'
import type { Phase2Snapshot } from '../shared/phase2'

export function installMeetings(window: BrowserWindow, recording: RecordingBackend, store: MeetingStore, onDeleted: (id: string) => void) {
  if(!store.setting('notes-enabled')&&!store.setting('notes')&&!store.setting('ai-provider'))store.setSetting('notes-enabled','false')
  markInterrupted(store)
  const settings = new NotesSettingsStore(store, safeStorage)
  networkGuard.configure(()=>{const value=settings.get();return value.provider==='openai'&&value.cloudEnabled},store)
  networkGuard.configureAI(() => settings.ai.selection())
  const aiConfiguration = new AIProviderConfiguration(settings.ai, enterAPIKey, url => shell.openExternal(url), undefined, () => settings.get().timeoutSeconds * 1000)
  let queued: ReturnType<typeof setImmediate> | undefined
  let disposed = false
  const diarizationLifetime = new AbortController()
  const changed = (): void => {
    if (queued || disposed) return
    queued = setImmediate(() => {
      queued = undefined
      if (!disposed && !window.isDestroyed()) window.webContents.send(ipcChannels.meetingsChanged)
    })
  }
  const refinement = new MeetingRefinement(store, runRefinementWorker, changed)
  refinement.recover()
  const sourceRoot = process.env.VINXA_SIDECAR_SOURCE || app.getAppPath()
  const notes = new MeetingNotesService(store, settings, changed, undefined, { ensure: async (id, signal) => {
    await refinement.ensure(id, signal)
    await finishSpeakers(store, id, sourceRoot, signal, changed)
  } })
  const disk=new DiskSpace(store.userData,changed)
  const operations=new Set<string>()
  const pendingOperations=new Set<Promise<unknown>>()
  const diarization=withDiarization(recording,store,changed,sourceRoot,undefined,()=>recording.mode === 'online' || (getAppSpeech()?.configuration.twoStage ?? false))
  const persisted=withMeetingPersistence(diarization.backend, store, notes, changed, undefined, id => {
    const speech = getAppSpeech()
    if (recording.mode !== 'online' && speech?.configuration.twoStage) {
      refinement.register(id, {
        language: speech.selectedLanguage as 'en' | 'hi' | 'en-hi' | null, hotwords: speech.configuration.hotwords
      })
      store.db.prepare("INSERT INTO postprocess_stages(meetingId,stage,status) VALUES(?,'speakers','pending')").run(id)
    }
  }, (id, config) => {
    if (installedSpeechModel(process.resourcesPath, 'small') && !store.get(id).refinement) refinement.register(id, config)
    store.db.prepare("INSERT OR IGNORE INTO postprocess_stages(meetingId,stage,status) VALUES(?,'speakers','pending')").run(id)
  })
  const priority = withRecordingPriority(persisted, notes, () => operations.size > 0, () => {
    setImmediate(() => { if (!disposed) void queue.tick().catch(() => undefined) })
  })
  const backend = disk.wrap(priority.backend)
  const queue=new NotesQueue(store,notes,changed,()=>!operations.size&&!priority.reserved&&!disposed&&
    (!getAppSpeech() || getAppSpeech()!.manager.ready || getAppSpeech()!.backgroundWorkAllowed))
  queue.start()
  void disk.check(2)
  async function exclusive<T>(id:string,operation:()=>Promise<T>,allowNotes=false):Promise<T>{
    if (priority.reserved && !store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping')").get()) throw new Error('Recording is starting. Wait for it to finish starting before another meeting operation.')
    if(operations.size||(!allowNotes&&notes.isRunning()))throw new Error('Another meeting operation is in progress.')
    operations.add(id)
    const work=Promise.resolve().then(operation)
    pendingOperations.add(work)
    try{return await work}finally{operations.delete(id);pendingOperations.delete(work)}
  }
  const workspace=new WorkspaceService(store,notes,window,changed,()=>!disposed&&!priority.reserved&&!notes.isRunning()&&
    [...operations].every(id=>id==='workspace')&&!store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping','processing')").get(),sourceRoot,
    operation=>exclusive('workspace',operation))
  workspace.start()
  function trusted(event: IpcMainInvokeEvent): void {
    if (disposed || window.isDestroyed() || event.senderFrame !== window.webContents.mainFrame) throw new Error('Untrusted meeting request.')
  }
  const channels: string[] = []
  function handle(channel: string, operation: (input: unknown) => unknown): void {
    channels.push(channel)
    ipcMain.handle(channel, (event, payload: unknown) => { trusted(event); return operation(payload) })
  }
  handle(ipcChannels.meetingsList, () => store.list())
  handle(ipcChannels.meetingsRecover,input=>{
    const id=meetingIdSchema.parse(input)
    return exclusive(id,async()=>{await recoverMeeting(store,id);changed()}).then(() => {
      void queue.tick().catch(() => undefined)
    })
  })
  handle(ipcChannels.notesRetryPending,()=>{queue.retry()})
  handle(aiProviderChannel, async input => {
    const command = aiConfigurationCommandSchema.parse(input)
    try { const result=await aiConfiguration.execute(command);if(command.type==='save')queue.retry();return result }
    finally { if (['save', 'remove-key', 'test', 'models'].includes(command.type)) changed() }
  })
  handle(ipcChannels.privacyStatus,async()=>{
    const value=settings.ai.selection(),cloud=value.provider!=='ollama'&&value.cloudConsent
    const availability=await Promise.resolve().then(() => {
      if(value.provider!=='ollama'&&!settings.ai.view().profiles[value.provider].connected)return {available:false,message:'Cloud AI provider is not verified. Reconnect and Test Connection in AI Provider settings.'}
      return new AIProcessingOrchestrator(settings.ai,5000).resolve().available()
    }).catch(()=>({available:false,message:'AI provider configuration is unavailable. Reconnect in AI Provider settings.'}))
    return {localOnly:!cloud && recording.mode !== 'online',provider:value.provider,...networkGuard.status(),
      pendingNotes:(store.db.prepare("SELECT COUNT(*) AS count FROM meetings WHERE notesStatus IN ('pending','processing') AND id NOT IN (SELECT meetingId FROM deletion_jobs)").get() as {count:number}).count,
      providerMessage:availability.message??(availability.available?'Notes provider is ready.':'Notes provider is unavailable.'),storageWarning:disk.warning,storageLocation:disk.location}
  })
  handle(ipcChannels.meetingsSearch, input => searchMeetings(store, searchQuerySchema.parse(input)))
  handle(ipcChannels.meetingsExport, input => {
    const value=exportRequestSchema.parse(input)
    if(deletionPending(store,value.id))throw new Error('Finish deleting this meeting before another operation.')
    return exclusive(value.id,()=>exportMeeting(window,store,value.id,value.format),true)
  })
  handle(ipcChannels.meetingsDelete, input => {
    const id=meetingIdSchema.parse(input)
    return exclusive(id,async()=>{
      assertMeetingIdle(store,id)
      const response=await dialog.showMessageBox(window,{type:'warning',title:'Permanently delete meeting?',
        message:'Delete '+store.meeting(id).title+'?',detail:'This removes the saved transcript, summary, decisions, actions, speaker names, consent receipt, search entries, audio and derived files, plus app migration backups containing this meeting. Exported copies and data previously sent to cloud services remain. This cannot be undone. File overwriting cannot guarantee secure erasure on SSDs or synced storage.',
        buttons:['Cancel','Permanently delete'],defaultId:0,cancelId:0,noLink:true})
      if(response.response!==1)return {cancelled:true}
      await deleteMeeting(store,id);onDeleted(id);changed();return {cancelled:false}
    })
  })
  handle(ipcChannels.meetingsGet, input => store.get(meetingIdSchema.parse(input)))
  handle(ipcChannels.refinementCommand, async input => {
    const command = meetingCommandSchema.parse(input)
    if (command.type !== 'refinement') throw new Error('Invalid refinement command.')
    if (priority.reserved || operations.size || deletionPending(store, command.id)) throw new Error('Finish recording or the current operation first.')
    if (store.meeting(command.id).recordingStatus !== 'completed') throw new Error('Finish saving the recording first.')
    const state = store.get(command.id).refinement?.status
    if (command.action === 'start' ? state && !['pending', 'failed', 'skipped'].includes(state)
      : !state || (['retry', 'apply-reviewed'].includes(command.action) ? state !== 'failed' : !['pending', 'running', 'failed'].includes(state))) {
      throw new Error('This refinement operation is no longer available. Refresh the meeting.')
    }
    operations.add(command.id)
    const work = (async () => {
      await notes.cancel(command.id)
      if (command.action === 'start') {
        if (!installedSpeechModel(process.resourcesPath, 'small')) throw new Error('Install the local small model before refining saved audio.')
        refinement.request(command.id, refinementSettings(store.userData, getAppSpeech()))
        if (recording.mode !== 'online' && !new DiarizationStore(store, command.id).registry().speakers.some(s => s.id.startsWith('dg-'))) {
          store.db.prepare("INSERT OR IGNORE INTO postprocess_stages(meetingId,stage,status) VALUES(?,'speakers','pending')").run(command.id)
        }
      }
      else if (command.action === 'retry') refinement.retry(command.id)
      else if (command.action === 'apply-reviewed') await refinement.applyReviewed(command.id)
      else refinement.useLive(command.id)
      changed()
    })()
    pendingOperations.add(work)
    try { await work } finally { operations.delete(command.id); pendingOperations.delete(work) }
    void queue.tick().catch(() => undefined)
    return store.get(command.id)
  })
  handle(ipcChannels.settingsGet, () => settings.get())
  handle(ipcChannels.settingsSet, input => {
    const update = settingsUpdateSchema.parse(input)
    if (update.speechModel !== 'default' && !installedSpeechModel(process.resourcesPath, update.speechModel)) {
      throw new Error('This speech model is missing from the local cache. Install it or select the startup default.')
    }
    const value = settings.save(update)
    queue.retry()
    changed()
    return value
  })
  const commands = { diarization: ipcChannels.diarizationCommand, rename: ipcChannels.meetingsRename, speaker: ipcChannels.speakerRename,
    action: ipcChannels.actionUpdate, notes: ipcChannels.notesGenerate,
    edit: ipcChannels.notesEdit, review: ipcChannels.notesReview, undo: ipcChannels.notesUndo } as const
  for (const [kind, channel] of Object.entries(commands)) {
    handle(channel, async input => {
      const command = meetingCommandSchema.parse(input)
      if (command.type !== kind) throw new Error('Meeting command does not match its channel.')
      if (command.type === 'refinement') throw new Error('Refinement has a separate command handler.')
      if(operations.size||deletionPending(store,command.id))throw new Error('Another operation or deletion is pending for this meeting.')
      if (command.type === 'notes' && (priority.reserved || store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping')").get())) {
        throw new Error('Stop the active recording before generating notes so the model does not slow live transcription.')
      }
      if (notes.isRunning(command.id) && command.type !== 'notes') throw new Error('Wait for note generation to finish before editing this meeting.')
      if (command.type === 'diarization') {
        if(command.command.action==='refine')await exclusive(command.id,()=>refineSpeakers(store,command.id,process.env.VINXA_SIDECAR_SOURCE || app.getAppPath(),diarizationLifetime.signal))
        else new DiarizationStore(store,command.id).edit(command.command)
        diarization.refresh(command.id)
      }
      else if (command.type === 'rename') store.rename(command.id, command.title)
      else if (command.type === 'speaker') store.renameSpeaker(command.id, command.source, command.name)
      else if (command.type === 'action') store.actionStatus(command.id, command.actionId, command.status)
      else if (command.type === 'edit') editIntelligence(store, command.id, command.patch)
      else if (command.type === 'review') reviewIntelligence(store, command.id, command.reviewed)
      else if (command.type === 'undo') undoIntelligence(store, command.id)
      else {
        if (notes.isRunning(command.id)) return store.get(command.id)
        if (command.replaceEdits && Object.entries(store.get(command.id).intelligence?.origins ?? {}).some(([section, origin]) => origin === 'edited' && (!command.section || command.section === 'all' || command.section === section))) {
          const confirmation = await dialog.showMessageBox(window, { type: 'warning', title: 'Replace edited notes?', message: 'Regenerate and replace your edited text?', detail: 'Your current version will be kept for Undo. By default, regeneration keeps your edits.', buttons: ['Keep edits', 'Replace edited text'], defaultId: 0, cancelId: 0, noLink: true })
          if (confirmation.response !== 1) return store.get(command.id)
          if (notes.isRunning(command.id) || operations.size || deletionPending(store, command.id)) throw new Error('Another meeting operation started. Try again.')
        }
        void notes.generate(command.id, {section: command.section, replaceEdits: command.replaceEdits}).catch(() => {
        store.notesStatus(command.id, 'failed', 'Notes could not be saved. Retry generation.'); changed()
        })
      }
      changed()
      return store.get(command.id)
    })
  }
  return {
    backend,
    changed,
    exclusive,
    workspace(input:WorkspaceRequest,snapshot:Phase2Snapshot){
      if(['check-recording','finish-onboarding'].includes(input.action))return exclusive('workspace',()=>workspace.request(input,snapshot),true)
      if(['inspect','copy-diagnostics','cancel-notes','retention-preview','microphone-privacy'].includes(input.action))return workspace.request(input,snapshot)
      return exclusive('workspace',()=>workspace.request(input,snapshot))
    },
    runBackground<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
      if (disposed || operations.size) return Promise.reject(new Error('Finish the current meeting operation before using Ask Vinxa.'))
      return notes.runBackground(operation)
    },
    beginShutdown(): void {
      // Cancel the shared queue before tools await their pending Ask requests.
      // Keep SQLite open until all tool/meeting operations have settled.
      void notes.close()
    },
    async close() {
      disposed = true
      aiConfiguration.close()
      diarizationLifetime.abort()
      disk.close()
      workspace.close()
      if (queued) clearImmediate(queued)
      channels.forEach(channel => ipcMain.removeHandler(channel))
      try { await notes.close();await queue.close();await Promise.allSettled(pendingOperations) } finally { networkGuard.detach();store.close() }
    }
  }
}
