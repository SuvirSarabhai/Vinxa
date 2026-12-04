import {it,expect,vi} from 'vitest'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {MeetingStore} from './db/repository'
import {MeetingAudioSpool} from './audio/spool'
import {MeetingEnhancement} from './meeting-enhancement'
import {enhancementState,reconcileSpeaker,selectTranscript,reconciliationIntervals} from './db/transcript-versions'
import {searchMeetings} from './db/search'
import {askMeetings} from './phase5/data'
import type {EnhancementRunner} from './enhancement-worker'
vi.mock('electron',()=>({app:{isPackaged:false,getAppPath:()=>'.'}}))

async function fixture(){
  const folder=mkdtempSync(join(tmpdir(),'vinxa-enhancement-')),store=new MeetingStore(folder),id=randomUUID()
  const models=join(folder,'models');vi.stubEnv('VINXA_MODEL_DIR',models)
  for(const name of ['small','small.en','large-v3']){
    const root=join(models,'models--Systran--faster-whisper-'+name),revision='a'.repeat(40),snapshot=join(root,'snapshots',revision)
    mkdirSync(snapshot,{recursive:true});mkdirSync(join(root,'refs'),{recursive:true});writeFileSync(join(root,'refs','main'),revision)
    for(const file of ['model.bin','config.json','tokenizer.json'])writeFileSync(join(snapshot,file),'')
  }
  const config={title:'Enhance',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:null}
  store.create(id,config,100)
  store.saveFinal({id:'live-local',meetingId:id,source:'mic',speakerId:'you',text:'Original local words',startMs:0,endMs:1000,isFinal:true})
  store.saveFinal({id:'live-remote',meetingId:id,source:'system',speakerId:'remote',text:'Original remote words',startMs:0,endMs:1000,isFinal:true})
  const spool=await MeetingAudioSpool.create(folder,id,config)
  await spool.append('mic',new Uint8Array(3200),{startSample:0});await spool.append('system',new Uint8Array(3200),{startSample:0})
  store.audio(id,await spool.finalize());store.recording(id,'completed',1100)
  store.renameParticipant(id,'remote','Navya')
  return {folder,store,id}
}
it('keeps original rows intact, joins existing speakers, selects enhanced, and uses its active text for search/Ask/insights',async()=>{
  const {folder,store,id}=await fixture()
  try {
    const before=store.db.prepare('SELECT * FROM transcript_segments').all(),original=store.get(id).enhancement!.selectedVersionId!
    store.db.prepare("INSERT INTO speaker_turns(meetingId,source,startMs,endMs,speakerId,confidence,status) VALUES (?,'system',0,1000,'wrong',1,'confirmed')").run(id)
    store.db.prepare("INSERT INTO speaker_assignments VALUES (?,'live-remote','remote',1,'manual')").run(id)
    expect(reconcileSpeaker('system',0,1000,reconciliationIntervals(store,id,store.originalTranscript(id)))).toBe('remote')
    const runner:EnhancementRunner=async(request,_signal,progress)=>{
      expect(request.model).toBe('small.en');expect(Object.keys(request.inputs)).toEqual(['mic','system']);progress(1,2);progress(2,2)
      return {model:'small.en',segments:[{source:'system',text:'Improved remote words',startMs:0,endMs:1000},{source:'mic',text:'Improved local words',startMs:0,endMs:1000}]}
    }
    const service=new MeetingEnhancement(store,runner,operation=>operation(new AbortController().signal),()=>{})
    service.start(id,'small.en')
    await vi.waitFor(()=>expect(store.get(id).enhancement!.versions.some(v=>v.kind==='enhanced'&&v.status==='completed')).toBe(true))
    const detail=store.get(id)
    expect(detail.transcript.find(s=>s.source==='system')?.speakerId).toBe('remote')
    expect(detail.speakers.remote).toBe('Navya')
    expect(detail.transcript.every((s,i,a)=>!i||s.startMs>=a[i-1].startMs)).toBe(true)
    expect(searchMeetings(store,'Improved').every(s=>s.segmentId?.startsWith(detail.enhancement!.selectedVersionId!))).toBe(true)
    expect(askMeetings(store,'Improved').some(s=>s.text.includes('Improved'))).toBe(true)
    const source=detail.transcript[0].id
    store.replaceInsights(id,{summary:'Improved words',decisions:[],actionItems:[]},'fixture','fixture',{summary:source,decisions:[],actions:[]})
    expect(store.db.prepare('SELECT segmentId FROM version_note_evidence WHERE meetingId=?').get(id)).toEqual({segmentId:source})
    selectTranscript(store,id,original)
    expect(store.transcript(id).map(s=>s.text)).toEqual(['Original local words','Original remote words'])
    expect(searchMeetings(store,'Improved').filter(s=>s.category==='Transcript')).toEqual([])
    expect(store.db.prepare('SELECT * FROM transcript_segments').all()).toEqual(before)
  }finally{store.close();vi.unstubAllEnvs();rmSync(folder,{recursive:true,force:true})}
})
it('cancels a running worker without completing/selecting a candidate and reports missing model/audio',async()=>{
  const {folder,store,id}=await fixture()
  try {
    let started!:()=>void;const ready=new Promise<void>(resolve=>{started=resolve})
    const before=store.transcript(id),runner:EnhancementRunner=async(_request,signal)=>{signal.throwIfAborted();started();return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}))}
    const service=new MeetingEnhancement(store,runner,operation=>operation(new AbortController().signal),()=>{})
    service.start(id,'small');await ready;await service.cancel(id)
    expect(store.get(id).enhancement!.versions.find(v=>v.kind==='enhanced')?.status).toBe('cancelled')
    expect(store.transcript(id)).toEqual(before)
    vi.stubEnv('VINXA_MODEL_DIR',join(folder,'missing-models'))
    expect(enhancementState(store,id).reason).toContain('not installed')
    unlinkSync(store.meeting(id).microphoneAudioPath!)
    expect(enhancementState(store,id).reason).toBe('audio file not found')
  }finally{store.close();vi.unstubAllEnvs();rmSync(folder,{recursive:true,force:true})}
})
it('reconciles only existing identities in the same source with a 50% threshold and rejects ties',()=>{
  const segment=(speakerId:string,startMs:number,endMs:number,source:'mic'|'system'='system')=>({id:speakerId,meetingId:'test',source,speakerId,text:'Words',startMs,endMs,isFinal:true})
  expect(reconcileSpeaker('system',0,1000,[segment('one',0,500)])).toBe('one')
  expect(reconcileSpeaker('system',0,1000,[segment('one',0,499)])).toBe('unknown')
  expect(reconcileSpeaker('system',0,1000,[segment('one',0,500),segment('two',500,1000)])).toBe('unknown')
  expect(reconcileSpeaker('mic',0,1000,[segment('one',0,1000)])).toBe('unknown')
})

it('runs speaker analysis before large-v3 word attribution and keeps speakers separate inside a segment',async()=>{
  const {folder,store,id}=await fixture()
  try {
    const analyze=vi.fn(async()=>{
      for(const [start,end,speaker] of [[0,500,'one'],[500,1000,'two']] as const)
        store.db.prepare("INSERT INTO speaker_turns(meetingId,source,startMs,endMs,speakerId,confidence,status) VALUES (?,'system',?,?,?,.8,'confirmed')").run(id,start,end,speaker)
    })
    const runner:EnhancementRunner=async(request)=>{
      expect(analyze).toHaveBeenCalledOnce();expect(request.model).toBe('large-v3')
      return {model:'large-v3',segments:[{source:'system',startMs:0,endMs:1000,text:' First second',words:[
        {text:' First',startMs:0,endMs:450},{text:' second',startMs:550,endMs:1000}]}]}
    }
    const service=new MeetingEnhancement(store,runner,operation=>operation(new AbortController().signal),()=>{},analyze)
    service.start(id,'large-v3')
    await vi.waitFor(()=>expect(store.get(id).enhancement!.versions.some(v=>v.model==='large-v3'&&v.status==='completed')).toBe(true))
    expect(store.transcript(id).map(s=>[s.speakerId,s.text])).toEqual([['one','First'],['two','second']])
  }finally{store.close();vi.unstubAllEnvs();rmSync(folder,{recursive:true,force:true})}
})
