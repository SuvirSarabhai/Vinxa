import { afterEach,expect,it,vi } from 'vitest'
import { mkdtemp,writeFile,readFile,rm,access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AudioImport } from './audio-import'
import { MeetingStore } from './db/repository'
import { RecordingStorage } from './recording-storage'
import { wavHeader } from './audio/wav-writer'
import { inspectImportAudio } from './audio-import-file'
import { transcriptExport } from '../shared/audio-import'
const mocks=vi.hoisted(()=>({choose:vi.fn(),save:vi.fn(),cloud:vi.fn()}))
vi.mock('electron',()=>({app:{},dialog:{showOpenDialog:mocks.choose,showSaveDialog:mocks.save}}))
vi.mock('./speech-service',()=>({getAppSpeech:()=>({selectedModel:'base.en',selectedLanguage:'en',configuration:{hotwords:'Vinxa'}})}))
vi.mock('./speech-connection',()=>({SpeechConnection:class {mode='offline'}}))
vi.mock('./sidecar-manager',()=>({installedSpeechModel:()=>'/installed/base.en',resolveSidecarRuntime:vi.fn()}))
vi.mock('./deepgram-stream',()=>({deepgramUrl:vi.fn(),DeepgramStream:mocks.cloud}))
const folders:string[]=[],stores:MeetingStore[]=[]
afterEach(async()=>{stores.splice(0).forEach(s=>s.close());for(const dir of folders.splice(0))await rm(dir,{recursive:true,force:true});vi.clearAllMocks()})
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'vinxa-import-test-'));folders.push(root)
  const path=join(root,'source.wav'),pcm=Buffer.alloc(32000,1)
  await writeFile(path,Buffer.concat([wavHeader(32000),pcm]))
  const store=new MeetingStore(join(root,'profile'));stores.push(store)
  mocks.choose.mockResolvedValue({canceled:false,filePaths:[path]})
  return {root,path,store}
}
it('validates media bytes and rejects wrong extensions, empty files and corrupt WAV',async()=>{
  const {root,path}=await fixture()
  expect((await inspectImportAudio(path)).durationMs).toBe(1000)
  const wrong=join(root,'audio.mp3');await writeFile(wrong,'not mp3')
  await expect(inspectImportAudio(wrong)).rejects.toThrow('WAV')
  await writeFile(path,Buffer.alloc(0));await expect(inspectImportAudio(path)).rejects.toThrow('empty')
  await writeFile(path,Buffer.alloc(44));await expect(inspectImportAudio(path)).rejects.toThrow('corrupt')
})
it('uses the configured local model, retains exact text, exports and saves only on explicit request',async()=>{
  const {root,path,store}=await fixture();let snapshot=''
  const runner=vi.fn(async(request:any)=>{snapshot=request.inputs.system;return {model:'base.en' as const,segments:[{source:'system' as const,startMs:20,endMs:900,text:' Original words.  '}]}})
  const service=new AudioImport({} as any,store,new RecordingStorage(store,()=>{}),fn=>fn(new AbortController().signal),()=>{},runner)
  await service.command({type:'choose'});expect(store.list().meetings).toHaveLength(0)
  await service.command({type:'generate'})
  await vi.waitFor(async()=>expect((await service.command({type:'view'})).status).toBe('completed'))
  expect(runner.mock.calls[0][0]).toMatchObject({model:'base.en',language:'en',hotwords:'Vinxa',importAudio:true})
  expect(mocks.cloud).not.toHaveBeenCalled();expect(store.list().meetings).toHaveLength(0)
  await expect(access(snapshot)).rejects.toThrow()
  const view=await service.command({type:'view'});expect(view.segments[0].text).toBe(' Original words.  ')
  for(const format of ['txt','srt','vtt'] as const){
    const output=join(root,'export.'+format);mocks.save.mockResolvedValue({canceled:false,filePath:output})
    await service.command({type:'export',format});expect(await readFile(output,'utf8')).toBe(transcriptExport(view.segments,format))
  }
  const saved=await service.command({type:'save'});expect(saved.savedMeetingId).toBeTruthy()
  const meeting=store.get(saved.savedMeetingId!);expect(meeting.transcript[0].text).toBe(' Original words.  ')
  expect(meeting.meeting.duration).toBe(1000);expect(meeting.insights).toBeNull()
  expect((await inspectImportAudio(meeting.meeting.systemAudioPath!)).durationMs).toBe(1000)
  await service.command({type:'save'});expect(store.list().meetings).toHaveLength(1)
  expect(await readFile(path)).toHaveLength(32044)
})
it('cancels a worker, removes its snapshot and keeps the source available for retry',async()=>{
  const {path,store}=await fixture();let snapshot=''
  const runner=vi.fn(async(request:any,signal:AbortSignal)=>{snapshot=request.inputs.system;return new Promise<any>((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('Cancelled')),{once:true}))})
  const service=new AudioImport({} as any,store,new RecordingStorage(store,()=>{}),fn=>fn(new AbortController().signal),()=>{},runner)
  await service.command({type:'choose'});await service.command({type:'generate'})
  await vi.waitFor(()=>expect(runner).toHaveBeenCalledOnce());const cancelled=await service.command({type:'cancel'})
  expect(cancelled.status).toBe('cancelled');expect(cancelled.file?.name).toBe('source.wav')
  await expect(access(snapshot)).rejects.toThrow();await access(path)
})
it('exports full-hour subtitle timestamps and rejects unusable timings',()=>{
  const segment={id:'x',meetingId:'y',source:'system' as const,speakerId:'unknown',text:'Exact <text>',startMs:3600123,endMs:3601567,isFinal:true}
  expect(transcriptExport([segment],'srt')).toContain('01:00:00,123 --> 01:00:01,567')
  expect(transcriptExport([segment],'vtt')).toContain('Exact &lt;text>')
  expect(()=>transcriptExport([{...segment,endMs:segment.startMs}],'srt')).toThrow('TXT')
})
