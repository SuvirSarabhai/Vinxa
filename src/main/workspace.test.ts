import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import type { Phase2Snapshot } from '../shared/phase2'
const native=vi.hoisted(()=>({confirm:vi.fn(),choose:vi.fn(),copy:vi.fn()}))
vi.mock('electron',()=>({app:{getVersion:()=> 'test-version'},clipboard:{writeText:native.copy},dialog:{showMessageBox:native.confirm,showOpenDialog:native.choose},safeStorage:{isEncryptionAvailable:()=>true,encryptString:(value:string)=>Buffer.from(value),decryptString:(value:Buffer)=>value.toString()},shell:{openExternal:vi.fn()}}))
vi.mock('./speech-service',()=>({getAppSpeech:()=>undefined}))
import { MeetingStore } from './db/repository'
import { WorkspaceService } from './workspace'
import { wavHeader } from './audio/wav-writer'
import { applyProfileReset,completeProfileReset } from './workspace-reset'
import { deleteMeeting } from './delete-meeting'
import { CloudSpeakerObserver } from './cloud-speaker-diagnostics'
const stores:MeetingStore[]=[],folders:string[]=[]
const config={title:'PRIVATE_TITLE_CANARY',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:'PRIVATE_DEVICE_CANARY'}
beforeEach(()=>{vi.clearAllMocks();native.confirm.mockResolvedValue({response:0});native.choose.mockResolvedValue({canceled:true,filePaths:[]})})
afterEach(()=>{for(const store of stores)if(store.db.open)store.close();for(const folder of folders)rmSync(folder,{recursive:true,force:true});stores.length=folders.length=0;vi.unstubAllEnvs()})
function fixture(){
  const folder=mkdtempSync(join(tmpdir(),'vinxa-workspace-'));folders.push(folder);vi.stubEnv('LOCALAPPDATA',folder);vi.stubEnv('OLLAMA_MODELS',join(folder,'ollama-cache'))
  const store=new MeetingStore(folder);stores.push(store)
  const id=randomUUID();store.create(id,config,Date.now()-7*86400_000)
  store.saveFinal({id:'private',meetingId:id,source:'mic',speakerId:'you',text:'PRIVATE_TRANSCRIPT_CANARY',startMs:0,endMs:100,isFinal:true})
  store.recording(id,'completed',Date.now()-6*86400_000)
  const notes={isRunning:()=>false,cancelForUser:vi.fn().mockResolvedValue(undefined),cancelAllForUser:vi.fn().mockResolvedValue(undefined)}
  const service=new WorkspaceService(store,notes,{} as BrowserWindow,vi.fn(),()=>true,folder,operation=>operation())
  const snapshot={mode:'local',state:'completed',config,sessionId:id,activeHotkeys:['Ctrl+Alt+S','Ctrl+Alt+P','Ctrl+Alt+X'],hotkeyErrors:[],engine:{ready:true,message:'test'},levels:{mic:null,system:null}} as unknown as Phase2Snapshot
  return {folder,store,id,notes,service,snapshot}
}
it('copies a safe diagnostics allowlist without transcript, title, device ID or keys',async()=>{
  const {store,service,snapshot}=fixture();store.setSetting('unrelated-private-key','PRIVATE_KEY_CANARY')
  const response=await service.request({action:'copy-diagnostics'},snapshot)
  const copied=native.copy.mock.calls[0][0] as string
  expect(copied).toContain('test-version')
  for(const value of ['PRIVATE_TITLE_CANARY','PRIVATE_TRANSCRIPT_CANARY','PRIVATE_DEVICE_CANARY','PRIVATE_KEY_CANARY'])expect(copied).not.toContain(value)
  expect(response.workspace?.totalMeetings).toBe(1)
})
it('includes validated speaker summaries while rejecting malformed private diagnostic rows', async () => {
  const { store, id, service, snapshot } = fixture()
  const observer = new CloudSpeakerObserver(randomUUID(), 'mic', false, 'wss://api.deepgram.com/v1/listen?language=multi&diarize_model=v1')
  const insert = store.db.prepare("INSERT INTO postprocess_chunks VALUES(?,'cloud-speaker-diagnostics',?,?)")
  insert.run(id, 'safe', JSON.stringify(observer.snapshot()))
  insert.run(id, 'bad', JSON.stringify({ transcript: 'PRIVATE_TRANSCRIPT_CANARY' }))
  await service.request({ action: 'copy-diagnostics' }, snapshot)
  const copied = native.copy.mock.calls[0][0] as string
  expect(JSON.parse(copied).cloudSpeakers).toHaveLength(1)
  expect(copied).not.toContain('PRIVATE_TRANSCRIPT_CANARY')
})
it('requires a live preview and honors retention cancellation',async()=>{
  const {store,service,snapshot,id}=fixture()
  await expect(service.request({action:'retention-save',days:2,token:randomUUID()},snapshot)).rejects.toThrow('Preview retention again')
  const preview=await service.request({action:'retention-preview',days:2},snapshot)
  expect(preview.workspace?.preview?.count).toBe(1)
  await service.request({action:'retention-save',days:2,token:preview.workspace!.preview!.token},snapshot)
  expect(store.meeting(id)).toBeTruthy();expect(store.setting('retention-days')).toBeUndefined()
})
it('checks saved WAVs and invalidates onboarding proof when source audio is removed',async()=>{
  const {folder,store,id,service,snapshot}=fixture(),directory=join(folder,'meetings',id);mkdirSync(directory,{recursive:true})
  const path=join(directory,'microphone.wav');writeFileSync(path,Buffer.concat([wavHeader(3200),Buffer.alloc(3200)]));store.audio(id,{microphoneAudioPath:path,systemAudioPath:null})
  expect((await service.request({action:'check-recording',id,source:'mic'},snapshot)).workspace?.readiness.micTestPassed).toBe(true)
  rmSync(path)
  expect((await service.request({action:'inspect'},snapshot)).workspace?.readiness.micTestPassed).toBe(false)
  writeFileSync(path,Buffer.alloc(3244))
  await expect(service.request({action:'check-recording',id,source:'mic'},snapshot)).rejects.toThrow('unexpected format')
})
it('deletes only audio after confirmation and keeps transcript and notes',async()=>{
  const {folder,store,id,service,snapshot}=fixture(),directory=join(folder,'meetings',id);mkdirSync(directory,{recursive:true})
  const path=join(directory,'microphone.wav');writeFileSync(path,Buffer.concat([wavHeader(3200),Buffer.alloc(3200)]));store.audio(id,{microphoneAudioPath:path,systemAudioPath:null})
  const queue=join(directory,'inference-queue-private');mkdirSync(queue);const snapshotFile=join(queue,'snapshot.f32');writeFileSync(snapshotFile,Buffer.alloc(6400))
  store.replaceInsights(id,{summary:'Retain these notes',decisions:[],actionItems:[]},'mock','mock')
  await service.request({action:'delete-audio',id},snapshot);expect(existsSync(path)).toBe(true)
  native.confirm.mockResolvedValueOnce({response:1});await service.request({action:'delete-audio',id},snapshot)
  expect(existsSync(path)).toBe(false);expect(existsSync(snapshotFile)).toBe(false);expect(store.get(id).insights?.summary).toBe('Retain these notes');expect(store.transcript(id)).toHaveLength(1);expect(store.meeting(id).microphoneAudioPath).toBeNull()
})
it('schedules reset first, then clears managed files only after restart processing',async()=>{
  const {folder,store,service,snapshot}=fixture();writeFileSync(join(folder,'unrelated.txt'),'keep')
  native.confirm.mockResolvedValueOnce({response:1});await service.request({action:'reset',confirmation:'DELETE ALL VINXA DATA'},snapshot)
  expect(existsSync(join(folder,'meetings.sqlite3'))).toBe(true)
  store.close();expect(await applyProfileReset(folder)).toBe(true)
  expect(existsSync(join(folder,'meetings.sqlite3'))).toBe(false);expect(existsSync(join(folder,'unrelated.txt'))).toBe(true)
  expect(existsSync(join(folder,'workspace-reset-request.json'))).toBe(true);await completeProfileReset(folder)
  expect(await applyProfileReset(folder)).toBe(false)
})
it('removes app migration backups containing a deleted meeting',async()=>{
  const {folder,store,id}=fixture(),backups=join(folder,'backups');mkdirSync(backups)
  const copy=join(backups,`before-schema-9-${randomUUID()}.sqlite3`)
  store.db.prepare('VACUUM main INTO ?').run(copy)
  await deleteMeeting(store,id)
  expect(existsSync(copy)).toBe(false);expect(store.list().meetings).toHaveLength(0)
})
it('deletes custom-folder audio and profile queue copies without retaining legacy backups or Ask history',async()=>{
  const {folder,store,id}=fixture(),external=mkdtempSync(join(tmpdir(),'vinxa-custom-audio-'));folders.push(external)
  const directory=join(external,'meetings',id);mkdirSync(directory,{recursive:true})
  const audio=join(directory,'Meeting_local.wav');writeFileSync(audio,Buffer.concat([wavHeader(3200),Buffer.alloc(3200)]));store.audio(id,{microphoneAudioPath:audio,systemAudioPath:null})
  const queue=join(folder,'meetings',id,'inference-queue-private');mkdirSync(queue,{recursive:true});writeFileSync(join(queue,'pending.f32'),Buffer.alloc(6400))
  store.db.prepare('INSERT INTO ask_conversations(scope,question,result,createdAt) VALUES (?,?,?,0)').run('','fixture',JSON.stringify({meetingId:id,text:'private evidence'}))
  const legacy=join(folder,'meetings.sqlite3.before-v14.bak');store.db.prepare('VACUUM main INTO ?').run(legacy)
  await deleteMeeting(store,id)
  expect(existsSync(audio)).toBe(false);expect(existsSync(queue)).toBe(false);expect(existsSync(legacy)).toBe(false)
  expect(store.db.prepare('SELECT COUNT(*) count FROM ask_conversations').get()).toEqual({count:0})
})
it('includes known custom recording folders in a confirmed next-launch reset',async()=>{
  const {folder,store,id,service,snapshot}=fixture(),external=mkdtempSync(join(tmpdir(),'vinxa-reset-custom-'));folders.push(external)
  const directory=join(external,'meetings',id);mkdirSync(directory,{recursive:true})
  const audio=join(directory,'Meeting_local.wav');writeFileSync(audio,Buffer.alloc(100));writeFileSync(join(external,'unrelated.txt'),'keep')
  store.audio(id,{microphoneAudioPath:audio,systemAudioPath:null});native.confirm.mockResolvedValueOnce({response:1})
  await service.request({action:'reset',confirmation:'DELETE ALL VINXA DATA'},snapshot)
  expect(existsSync(audio)).toBe(true);store.close();expect(await applyProfileReset(folder)).toBe(true)
  expect(existsSync(audio)).toBe(false);expect(existsSync(join(external,'unrelated.txt'))).toBe(true)
})
