import { app, clipboard, dialog, safeStorage, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { lstat, readdir, mkdir, writeFile, statfs, open, rmdir } from 'node:fs/promises'
import { join, resolve, parse } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { MeetingStore } from './db/repository'
import type { MeetingNotesService } from './insights/meeting-notes'
import type { Phase2Snapshot } from '../shared/phase2'
import type { WorkspaceRequest, WorkspaceView } from '../shared/workspace'
import { workspaceRequestSchema } from '../shared/workspace'
import { assertMeetingIdle, deleteMeeting, eraseFile, deletionPending } from './delete-meeting'
import { inside, managedFiles } from './managed-files'
import { diarizationRuntime } from './diarization/worker'
import { getAppSpeech } from './speech-service'
import { meetingMarkdown } from './export/markdown'
import { requestProfileReset } from './workspace-reset'
import { NotesSettingsStore } from './insights/settings'
import { AIProcessingOrchestrator } from './insights/ai-orchestrator'
import { existsSync } from 'node:fs'
import { cloudSpeakerDiagnosticsSchema } from '../shared/cloud-speaker-diagnostics'

async function size(path:string,skipped:{links:number}):Promise<number>{
  let info
  try{info=await lstat(path)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 0;throw error}
  if(info.isSymbolicLink()){skipped.links++;return 0}
  if(info.isFile())return info.size
  if(!info.isDirectory())return 0
  let total=0
  for(const entry of await readdir(path))total+=await size(join(path,entry),skipped)
  return total
}
export function localDiarizationReadiness(root:string):WorkspaceView['diarization']{
  try{const runtime=diarizationRuntime(root,process.resourcesPath);return {ready:!!runtime.command,message:'Local runtime and configured speaker model found. Run the two-speaker acceptance check to verify inference.'}}
  catch{return {ready:false,message:'Local diarization is not configured. Run .\\.venv\\Scripts\\python.exe scripts/setup-diarization.py, then restart. Source labels still work.'}}
}

export class WorkspaceService {
  private timer?:ReturnType<typeof setInterval>
  private sweeping=false
  private preview?:{token:string;days:number;ids:string[];expires:number}
  private storageCache?:WorkspaceView['storage']
  private storageAt=0
  private storageWork?:Promise<WorkspaceView['storage']>
  constructor(private store:MeetingStore,private notes:Pick<MeetingNotesService,'isRunning'|'cancelForUser'|'cancelAllForUser'>,private window:BrowserWindow,
    private changed:()=>void,private idle:()=>boolean,private sourceRoot:string,
    private exclusive:<T>(operation:()=>Promise<T>)=>Promise<T>){}
  start():void{const tick=()=>{if(this.idle())void this.exclusive(()=>this.sweep()).catch(()=>undefined)};this.timer=setInterval(tick,60_000);this.timer.unref();tick()}
  close():void{clearInterval(this.timer)}
  private expired(days:number):string[]{return (this.store.db.prepare("SELECT id FROM meetings WHERE recordingStatus='completed' AND startedAt<? AND id NOT IN (SELECT meetingId FROM deletion_jobs) ORDER BY id").all(Date.now()-days*86400_000) as {id:string}[]).map(row=>row.id)}
  private async sweep():Promise<void>{
    if(this.sweeping||!this.idle())return
    const days=Number(this.store.setting('retention-days')??0),last=Number(this.store.setting('retention-last')??0)
    if(!days||Date.now()-last<86400_000)return
    this.sweeping=true
    try{
      for(const id of this.expired(days)){if(!this.idle())return;await deleteMeeting(this.store,id)}
      this.store.setSetting('retention-last',String(Date.now()));this.store.setSetting('retention-error','')
    }catch{this.store.setSetting('retention-error','Retention cleanup did not finish. No success is claimed; review Library and retry deletion.')}
    finally{this.sweeping=false;this.changed()}
  }
  private async storage():Promise<WorkspaceView['storage']>{
    if(this.storageCache&&Date.now()-this.storageAt<10_000)return this.storageCache
    if(this.storageWork)return this.storageWork
    this.storageWork=this.measureStorage().then(value=>{this.storageCache=value;this.storageAt=Date.now();return value}).finally(()=>{this.storageWork=undefined})
    return this.storageWork
  }
  private async measureStorage():Promise<WorkspaceView['storage']>{
    const skipped={links:0},root=this.store.userData
    let audioBytes=0,databaseBytes=0,otherBytes=0,backupBytes=0
    for(const entry of await readdir(root)){
      const bytes=await size(join(root,entry),skipped)
      if(entry==='meetings')audioBytes+=bytes
      else if(/^meetings\.sqlite3\.before-v\d+\.bak$/.test(entry))backupBytes+=bytes
      else if(entry.startsWith('meetings.sqlite3'))databaseBytes+=bytes
      else if(entry==='backups')backupBytes+=bytes
      else otherBytes+=bytes
    }
    for(const meeting of this.store.list().meetings){
      const paths=[meeting.microphoneAudioPath,meeting.systemAudioPath]
      if(paths.some(path=>path&&!inside(root,path))){
        const files=await managedFiles(root,meeting.id,paths)
        for(const file of files.files)if(!inside(root,file))audioBytes+=(await lstat(file)).size
      }
    }
    let modelBytes=0
    const roots=[join(process.env.LOCALAPPDATA??root,'Vinxa','models'),join(process.resourcesPath??root,'models'),process.env.OLLAMA_MODELS||join(homedir(),'.ollama','models')]
    for(const path of new Set(roots.map(path=>resolve(path))))if(path!==parse(path).root)modelBytes+=await size(path,skipped)
    const speakers=join(process.env.LOCALAPPDATA??root,'Vinxa','diarization')
    try{for(const entry of await readdir(speakers))if(entry.endsWith('.onnx'))modelBytes+=await size(join(speakers,entry),skipped)}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
    return {audioBytes,databaseBytes,modelBytes,otherBytes,backupBytes,skippedLinks:skipped.links}
  }
  async inspect(snapshot:Phase2Snapshot):Promise<WorkspaceView>{
    const storage=await this.storage(),{audioBytes,databaseBytes,modelBytes,backupBytes}=storage,root=this.store.userData
    const stats=this.store.db.prepare("SELECT COUNT(*) totalMeetings,COALESCE(SUM(duration),0) recordedMs,(SELECT COUNT(*) FROM action_items WHERE status='pending') pendingActions FROM meetings").get() as {totalMeetings:number;recordedMs:number;pendingActions:number}
    const diarization=localDiarizationReadiness(this.sourceRoot),speech=getAppSpeech()
    const provider=new NotesSettingsStore(this.store,safeStorage).ai.view()
    let freeBytes=0
    try{const free=await statfs(root);freeBytes=Number(free.bavail)*Number(free.bsize)}catch{}
    const testPassed=(source:string)=>{try{const check=JSON.parse(this.store.setting('onboarding-'+source+'-check')??'null');const path=check&&this.store.meeting(check.id)[source==='mic'?'microphoneAudioPath':'systemAudioPath'];return typeof check?.at==='number'&&check.at<=Date.now()&&Date.now()-check.at<86400_000&&typeof path==='string'&&existsSync(path)}catch{return false}}
    const report={version:app.getVersion(),platform:process.platform,architecture:process.arch,recordingState:snapshot.state,
      speechMode:snapshot.mode,activeSpeechProvider:snapshot.engine.provider??snapshot.mode,engineReady:snapshot.engine.ready,
      model:speech?.selectedModel??(snapshot.mode==='online'?'Deepgram Nova-3':'not initialized'),
      microphoneSelected:snapshot.config.microphoneDeviceId?'selected device (identifier omitted)':'default',
      microphoneEnabled:snapshot.config.microphoneEnabled,systemAudioEnabled:snapshot.config.systemAudioEnabled,
      registeredShortcuts:snapshot.activeHotkeys,shortcutErrors:snapshot.hotkeyErrors.length,localDiarizationReady:diarization.ready,
      storage:{audioBytes,databaseBytes,modelBytes,backupBytes},notesJobs:this.notes.isRunning()?1:0,
      cloudSpeakers:(this.store.db.prepare("SELECT value FROM postprocess_chunks WHERE stage='cloud-speaker-diagnostics' ORDER BY rowid DESC LIMIT 6").all() as {value:string}[]).flatMap(row=>{
        try{const result=cloudSpeakerDiagnosticsSchema.safeParse(JSON.parse(row.value));return result.success?[result.data]:[]}catch{return []}
      })}
    return {...stats,version:app.getVersion(),storage,
      retentionDays:Number(this.store.setting('retention-days')??0),retentionError:this.store.setting('retention-error')||undefined,diarization,diagnostics:JSON.stringify(report,null,2),
      readiness:{freeBytes,speechReady:snapshot.engine.ready,shortcutsReady:snapshot.activeHotkeys.length>=3&&snapshot.hotkeyErrors.length===0,notesVerified:provider.profiles[provider.provider].connected,notesEnabled:this.store.setting('notes-enabled')!=='false',onboardingComplete:this.store.setting('onboarding-complete')==='true',micTestPassed:testPassed('mic'),systemTestPassed:testPassed('system')}}
  }
  async request(input:WorkspaceRequest,snapshot:Phase2Snapshot):Promise<{message:string;workspace?:WorkspaceView}>{
    const command=workspaceRequestSchema.parse(input)
    if(command.action==='inspect')return {message:'Workspace status loaded.',workspace:await this.inspect(snapshot)}
    if(command.action==='copy-diagnostics'){const view=await this.inspect(snapshot);clipboard.writeText(view.diagnostics);return {message:'Diagnostics copied. Transcript text, titles, hotwords, device identifiers, paths and API keys are excluded.',workspace:view}}
    if(command.action==='check-recording'){
      if(snapshot.mode==='demo'||snapshot.sessionId!==command.id)throw new Error('Use the current real test recording; demo data cannot pass setup.')
      const meeting=this.store.meeting(command.id)
      if(meeting.recordingStatus!=='completed')throw new Error('Stop and save the test recording before checking it.')
      const path=command.source==='mic'?meeting.microphoneAudioPath:meeting.systemAudioPath
      if(!path)throw new Error('The selected source has no saved audio.')
      const files=await managedFiles(this.store.userData,command.id,[path]);if(!files.files.includes(path))throw new Error('Saved test audio is missing.')
      const file=await open(path,'r');let samples=0
      try{const header=Buffer.alloc(44);const read=await file.read(header,0,44,0);const info=await file.stat();if(read.bytesRead!==44||header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE'||header.toString('ascii',12,16)!=='fmt '||header.readUInt32LE(16)!==16||header.readUInt16LE(20)!==1||header.readUInt32LE(24)!==16000||header.readUInt16LE(22)!==1||header.readUInt16LE(34)!==16||header.toString('ascii',36,40)!=='data')throw new Error('Test WAV has an unexpected format.');samples=header.readUInt32LE(40)/2;if(!Number.isInteger(samples)||samples<1600||info.size<44+samples*2)throw new Error('Test WAV is empty or incomplete.')}finally{await file.close()}
      this.store.setSetting('onboarding-'+command.source+'-check',JSON.stringify({id:command.id,at:Date.now(),samples}))
      return {message:'Saved test audio verified. Listen to the recording and check the transcript for recognition quality.',workspace:{...await this.inspect(snapshot),audioCheck:{source:command.source,samples}}}
    }
    if(command.action==='finish-onboarding'){
      const view=await this.inspect(snapshot)
      if(['recording','paused','stopping'].includes(snapshot.state))throw new Error('Stop the setup test recording before completing onboarding.')
      if(!view.readiness.speechReady||!view.readiness.shortcutsReady||view.readiness.freeBytes<256*1024*1024||command.notes&&!view.readiness.notesVerified)throw new Error('Complete model/connection, storage, registered-shortcut and selected notes-provider checks first.')
      if(!view.readiness.micTestPassed||!view.readiness.systemTestPassed)throw new Error('Complete both real source recording checks within the last 24 hours.')
      if(command.notes){
        const settings=new NotesSettingsStore(this.store,safeStorage)
        const provider=new AIProcessingOrchestrator(settings.ai,settings.get().timeoutSeconds*1000).resolve()
        const available=await provider.available(AbortSignal.timeout(10_000))
        if(!available.available)throw new Error(available.message||'The selected notes provider is not responding. Start it and retry setup, or choose transcription-only mode.')
      }
      if(!command.notes)await this.notes.cancelAllForUser()
      this.store.setSetting('notes-enabled',String(command.notes));this.store.setSetting('onboarding-complete','true')
      this.store.setSetting('onboarding-receipt',JSON.stringify({at:Date.now(),privacy:true,microphoneNotice:true,notes:command.notes,version:1}))
      this.changed();return {message:'Guided setup checks completed. Future recording still requires participant consent.',workspace:await this.inspect(snapshot)}
    }
    if(command.action==='cancel-notes'){this.store.meeting(command.id);await this.notes.cancelForUser(command.id);return {message:'Processing cancelled. Saved data retained.'}}
    if(command.action==='microphone-privacy'){
      if(process.platform!=='win32')throw new Error('Open microphone permissions in your operating system settings.')
      await shell.openExternal('ms-settings:privacy-microphone');return {message:'Opened Windows microphone privacy settings.'}
    }
    if(this.sweeping||!this.idle())throw new Error('Finish recording and current notes/meeting operations before changing stored data.')
    if(command.action==='restart-speech'){
      const speech=getAppSpeech();if(!speech)throw new Error('Select Offline mode and restart Vinxa before warming a local speech engine.')
      await speech.restart();return {message:'Local speech engine restarted.',workspace:await this.inspect(snapshot)}
    }
    if(command.action==='retention-preview'){
      const ids=this.expired(command.days),token=randomUUID();this.preview={token,ids,days:command.days,expires:Date.now()+300_000}
      return {message:`${ids.length} completed meetings are older than ${command.days} days. App migration backups containing deleted meetings are also removed; exported copies remain.`,workspace:{...await this.inspect(snapshot),preview:{token,count:ids.length,cutoff:Date.now()-command.days*86400_000}}}
    }
    if(command.action==='retention-save'){
      if(command.days){
        const preview=this.preview
        if(!preview||preview.token!==command.token||preview.days!==command.days||Date.now()>preview.expires||JSON.stringify(preview.ids)!==JSON.stringify(this.expired(command.days)))throw new Error('Preview retention again before enabling it; the preview expired or meetings changed.')
        const confirm=await dialog.showMessageBox(this.window,{type:'warning',message:`Enable ${command.days}-day retention?`,detail:`${preview.ids.length} completed meetings will be removed now, then cleanup runs daily. Audio, notes, transcripts and app migration backups containing them are removed. Exported copies remain. This cannot be undone.`,buttons:['Cancel','Enable retention'],defaultId:0,cancelId:0})
        if(confirm.response!==1)return {message:'Retention unchanged.'}
      }
      this.store.setSetting('retention-days',String(command.days));this.store.setSetting('retention-last','0');this.preview=undefined
      await this.sweep();this.changed();return {message:command.days?'Retention enabled. Check Library and cleanup status.':'Automatic retention disabled.',workspace:await this.inspect(snapshot)}
    }
    if(command.action==='delete-audio'){
      assertMeetingIdle(this.store,command.id)
      if(deletionPending(this.store,command.id))throw new Error('Finish the pending meeting deletion before changing its audio.')
      const meeting=this.store.meeting(command.id),paths=await managedFiles(this.store.userData,command.id,[meeting.microphoneAudioPath,meeting.systemAudioPath])
      const confirm=await dialog.showMessageBox(this.window,{type:'warning',message:'Delete this meeting’s audio only?',detail:'Transcript and notes remain. Refinement and speaker analysis cannot use deleted audio. Exported copies remain. SSD erasure cannot be guaranteed.',buttons:['Cancel','Delete audio'],defaultId:0,cancelId:0})
      if(confirm.response!==1)return {message:'Audio retained.'}
      // Clean derivative snapshots first. Keep at least the WAV reference until
      // cleanup succeeds so a failed cleanup remains retryable from the UI.
      const registered=new Set([meeting.microphoneAudioPath,meeting.systemAudioPath])
      for(const path of paths.files)if(!registered.has(path)&&/\.(?:wav|pcm|f32|npy|npz)(?:\.tmp)?$/i.test(path))await eraseFile(path)
      for(const path of paths.directories)if(path!==paths.directory&&/[\\/]inference-queue-[^\\/]+$/.test(path))await rmdir(path)
      // Persist each removal independently: a failure on the second source must
      // not leave the first source advertised as available.
      for(const source of ['mic','system'] as const){
        const current=this.store.meeting(command.id),field=source==='mic'?'microphoneAudioPath':'systemAudioPath',path=current[field]
        if(path&&paths.files.includes(path))await eraseFile(path)
        this.store.audio(command.id,{microphoneAudioPath:source==='mic'?null:current.microphoneAudioPath,systemAudioPath:source==='system'?null:current.systemAudioPath})
        this.storageAt=0;this.changed()
      }
      this.store.db.prepare("UPDATE meetings SET error='Audio removed by you. Transcript and notes retained.' WHERE id=?").run(command.id)
      this.changed();return {message:'Audio deleted. Transcript and notes retained.'}
    }
    if(command.action==='export-all'){
      const choice=await dialog.showOpenDialog(this.window,{title:'Choose where to export all meeting text',properties:['openDirectory','createDirectory']})
      if(choice.canceled||!choice.filePaths[0])return {message:'Export cancelled.'}
      if(inside(this.store.userData,choice.filePaths[0]))throw new Error('Choose an export location outside the Vinxa profile.')
      const directory=join(choice.filePaths[0],'Vinxa-export-'+randomUUID());await mkdir(directory)
      let count=0
      for(const meeting of this.store.list().meetings){
        const detail=this.store.get(meeting.id)
        const safe={...detail,meeting:{...detail.meeting,microphoneAudioPath:null,systemAudioPath:null}}
        await writeFile(join(directory,meeting.id+'.json'),JSON.stringify(safe,null,2),{flag:'wx'})
        await writeFile(join(directory,meeting.id+'.md'),meetingMarkdown(detail),{flag:'wx'});count++
      }
      await writeFile(join(directory,'manifest.json'),JSON.stringify({version:1,meetings:count,audioIncluded:false,credentialsIncluded:false}),{flag:'wx'})
      return {message:`Exported ${count} meetings as Markdown and JSON. Audio, credentials and settings are excluded. Exported copies are not covered by profile encryption.`}
    }
    if(command.action==='reset'){
      const confirm=await dialog.showMessageBox(this.window,{type:'warning',message:'Reset all Vinxa meeting data and settings?',detail:'This removes meetings, transcripts, notes, credentials, consent records and backups from this profile on next launch. Exported copies remain. This cannot be undone.',buttons:['Cancel','Reset on next launch'],defaultId:0,cancelId:0})
      if(confirm.response!==1)return {message:'Reset cancelled.'}
      await requestProfileReset(this.store.userData,this.store.list().meetings.map(meeting=>({id:meeting.id,paths:[meeting.microphoneAudioPath,meeting.systemAudioPath]})));return {message:'Reset scheduled. Quit from the tray, then reopen. Managed audio in custom recording folders is included. No files are removed while this session is open.'}
    }
    throw new Error('Unknown workspace operation.')
  }
}
