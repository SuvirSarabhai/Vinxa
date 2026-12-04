import { confirmWithConsent } from '../consent-test-helper'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { SpeakerRegistry, alignSpeaker } from './registry'
import { DiarizationStore } from './store'
import { MeetingStore } from '../db/repository'
import { searchMeetings } from '../db/search'
import { withDiarization } from './backend'
import { withMeetingPersistence } from '../persistent-recording-backend'
import { SessionController } from '../session-controller'
import type { BackendEvents, RecordingBackend } from '../../shared/phase2'
import type { Evidence, AudioWindow } from './worker'
import type { SpeakerTurn } from '../../shared/diarization'
import { CloudSpeakerObserver } from '../cloud-speaker-diagnostics'

const folders:string[]=[],stores:MeetingStore[]=[]
const vector=(axis:number)=>Array.from({length:32},(_,i)=>i===axis?1:0)
const config={title:'Speaker test',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:null}
afterEach(()=>{for(const s of stores.splice(0))if(s.db.open)s.close();for(const f of folders.splice(0))rmSync(f,{recursive:true,force:true})})
function fixture(){const folder=mkdtempSync(join(tmpdir(),'vinxa-speakers-'));folders.push(folder);const store=new MeetingStore(folder);stores.push(store);const id=randomUUID();store.create(id,config,0);const data=new DiarizationStore(store,id);data.start('shared');return {store,id,data,folder}}
function segment(id:string,key='segment',source:'mic'|'system'='system',startMs=0,endMs=2000){return {id:key,meetingId:id,source,speakerId:'provider-123',text:'Friday शुक्रवार unchanged',startMs,endMs,isFinal:true}}

it('persists bounded cloud diagnostics with the meeting and flushes the final connection state', async () => {
  const { store, id } = fixture()
  const observer = new CloudSpeakerObserver(randomUUID(), 'mic', false, 'wss://api.deepgram.com/v1/listen?language=multi&diarize_model=v1')
  let callbacks: BackendEvents
  const backend: RecordingBackend = { mode: 'online', start: async (_config, _id, events) => {
    callbacks = events
    observer.state('open'); events.cloudSpeakerDiagnostics?.(observer.snapshot())
  }, pause: async () => {}, resume: async () => {}, stop: async () => {
    observer.state('closed'); callbacks.cloudSpeakerDiagnostics?.(observer.snapshot())
  } }
  const wrapped = withDiarization(backend, store, () => {}, '', vi.fn())
  await wrapped.backend.start({ ...config, microphoneMode: 'shared' }, id,
    { transcript: vi.fn(), notice: vi.fn(), levels: vi.fn(), failure: vi.fn() })
  await wrapped.backend.stop()
  const rows = store.db.prepare("SELECT value FROM postprocess_chunks WHERE meetingId=? AND stage='cloud-speaker-diagnostics'").all(id) as { value: string }[]
  expect(rows).toHaveLength(1)
  expect(JSON.parse(rows[0].value)).toMatchObject({ state: 'closed', source: 'mic', personalMic: false })
})

it('keeps cloud speaker identities editable in the saved transcript without starting native diarization',async()=>{
  const {store,id}=fixture(),factory=vi.fn(),speakerAssignments=vi.fn()
  const cloud={...segment(id),speakerId:'dg-system-stream-1'}
  const backend:RecordingBackend={mode:'online',start:async(_config,_id,events)=>{events.transcript(cloud)},pause:async()=>{},resume:async()=>{},stop:async()=>{}}
  const wrapped=withDiarization(backend,store,()=>{},'',factory)
  await wrapped.backend.start(config,id,{transcript:value=>store.saveFinal(value),notice:vi.fn(),levels:vi.fn(),failure:vi.fn(),speakerAssignments})
  expect(factory).not.toHaveBeenCalled()
  expect(store.transcript(id)[0].speakerId).toBe(cloud.speakerId)
  expect(store.get(id).speakers.you).toBe('Speaker 1')
  expect(store.get(id).speakers[cloud.speakerId]).toBe('Speaker 2')
  const data=new DiarizationStore(store,id)
  data.edit({action:'rename',speakerId:cloud.speakerId,name:'Navya'})
  expect(store.get(id).speakers[cloud.speakerId]).toBe('Navya')
  await wrapped.backend.stop()
})

it('defers native speaker work in two-model mode while preserving audio callbacks', async () => {
  const { store, id } = fixture()
  const factory = vi.fn()
  const audioFrame = vi.fn().mockResolvedValue(undefined)
  const backend: RecordingBackend = { mode: 'local',
    start: async (_config, _id, events) => { await events.audioFrame?.('system', new Uint8Array(3200),
      { sequence: 0, startSample: 0, sampleCount: 1600, captureTimeMs: 0, captureErrorMs: 0, captureKind: 'render-estimate' }) },
    pause: async () => {}, resume: async () => {}, stop: async () => {} }
  const wrapped = withDiarization(backend, store, () => {}, '', factory, () => true)
  await wrapped.backend.start(config, id, { transcript: vi.fn(), notice: vi.fn(), levels: vi.fn(), failure: vi.fn(), audioFrame })
  expect(factory).not.toHaveBeenCalled()
  expect(audioFrame).toHaveBeenCalledOnce()
  expect(new DiarizationStore(store, id).view().message).toContain('after small refinement')
  await wrapped.backend.stop()
})

it('reuses returning speakers, stays bounded over a long session and rejects short/ambiguous evidence',()=>{
  const r=new SpeakerRegistry()
  const first=r.assign(vector(0),'system',2000)
  expect(first.status).toBe('tentative')
  const second=r.assign(vector(1),'system',2000)
  expect(second.speakerId).not.toBe(first.speakerId)
  for(let i=0;i<10000;i++)expect(r.assign(vector(i%3),'system',2000).speakerId).not.toBe('unknown')
  expect(r.speakers).toHaveLength(3)
  expect(r.assign(vector(0),'system',2000)).toMatchObject({speakerId:first.speakerId,status:'confirmed'})
  expect(r.assign(vector(0),'system',300).speakerId).toBe('unknown')
  const mixed=vector(0).map((v,i)=>v+(i===1?1:0))
  expect(r.assign(mixed,'system',2000).speakerId).toBe('unknown')
  expect(r.assign(Array(32).fill(NaN),'system',2000).speakerId).toBe('unknown')
})

it('aligns only temporal evidence, does not count duplicate overlap twice, and rejects mixed turns',()=>{
  const s={source:'system' as const,startMs:1000,endMs:3000}
  const turn:SpeakerTurn={source:'system',speakerId:'a',startMs:1000,endMs:3000,confidence:0.9,status:'confirmed'}
  expect(alignSpeaker(s,[turn]).speakerId).toBe('a')
  expect(alignSpeaker(s,[{...turn,startMs:0,endMs:999}]).speakerId).toBe('unknown')
  expect(alignSpeaker(s,[{...turn,endMs:1800},{...turn,endMs:1800}]).speakerId).toBe('unknown')
  expect(alignSpeaker(s,[turn,{...turn,speakerId:'b',startMs:2000}]).speakerId).toBe('unknown')
  expect(alignSpeaker({...s,source:'mic'},[turn]).speakerId).toBe('unknown')
})

it('persists identity, rename, merge, manual correction and undo without editing recognized text or timestamps',()=>{
  const {store,id,data,folder}=fixture()
  const one=segment(id),two=segment(id,'second','system',2000,4000)
  store.saveFinal(one);store.saveFinal(two)
  const original=store.db.prepare('SELECT * FROM transcript_segments ORDER BY id').all()
  const registry=data.registry(),a=registry.assign(vector(0),'system',2000),b=registry.assign(vector(1),'system',2000)
  data.evidence([{...a,source:'system',startMs:0,endMs:2000},{...b,source:'system',startMs:2000,endMs:4000}],registry)
  data.edit({action:'rename',speakerId:a.speakerId,name:'Navya'})
  expect(store.get(id).speakers[a.speakerId]).toBe('Navya')
  expect(searchMeetings(store,'Friday')[0].speaker).toBe('Navya')
  data.edit({action:'correct',segmentId:'second',speakerId:a.speakerId})
  data.evidence([{...b,source:'system',startMs:2000,endMs:4000}],registry)
  expect(data.view().assignments.second).toMatchObject({speakerId:a.speakerId,status:'manual'})
  data.edit({action:'undo'})
  expect(data.view().assignments.second.speakerId).toBe(b.speakerId)
  data.edit({action:'merge',speakerId:b.speakerId,targetId:a.speakerId})
  expect(data.registry().assign(vector(1),'system',2000).speakerId).toBe(a.speakerId)
  expect(data.view().assignments.second.speakerId).toBe(a.speakerId)
  data.edit({action:'undo'})
  expect(data.view().assignments.second.speakerId).toBe(b.speakerId)
  expect(store.db.prepare('SELECT * FROM transcript_segments ORDER BY id').all()).toEqual(original)
  store.close();const reopened=new MeetingStore(folder);stores.push(reopened)
  expect(reopened.get(id).speakers[a.speakerId]).toBe('Navya')
  expect(reopened.transcript(id)[0].speakerId).toBe(a.speakerId)
  expect(new DiarizationStore(reopened,id).registry().assign(vector(0),'system',2000).speakerId).toBe(a.speakerId)
})

it('uses You only for isolated microphones and protects manual Unknown from later inference',()=>{
  const {store,id,data}=fixture();const s=segment(id,'mic','mic');store.saveFinal(s)
  expect(data.assign(s).speakerId).toBe('unknown')
  expect(()=>data.edit({action:'correct',segmentId:s.id,speakerId:'you'})).toThrow('isolated')
  store.db.prepare("UPDATE diarization_sessions SET microphoneMode='isolated'").run()
  expect(data.assign(s).speakerId).toBe('you')
  data.edit({action:'correct',segmentId:s.id,speakerId:'unknown'})
  expect(data.assign(s)).toMatchObject({speakerId:'unknown',status:'manual'})
})

it('taps remote PCM, preserves byte-for-byte capture and STT callbacks, and updates finalized live labels without duplicates',async()=>{
  const {store,folder}=fixture()
  let callbacks!:BackendEvents, receive!:(w:AudioWindow,e:Evidence)=>void
  const windows:AudioWindow[]=[],pcm=Buffer.alloc(3200,42),saved:Buffer[]=[]
  const backend:RecordingBackend={mode:'local',start:async(_c,_id,e)=>{callbacks=e},pause:async()=>{},resume:async()=>{},stop:async()=>{}}
  const diarization=withDiarization(backend,store,()=>{},folder,(r)=>{receive=r;return {offer:w=>windows.push(w),close:async()=>{}}})
  const persisted=withMeetingPersistence(diarization.backend,store,{generate:async()=>{}},()=>{},async()=>({paths:{microphoneAudioPath:null,systemAudioPath:null},append:async(_s,p)=>{saved.push(Buffer.from(p))},endSource:async()=>{},finalize:async()=>({microphoneAudioPath:null,systemAudioPath:null})}))
  const controller=new SessionController(persisted,async()=>{})
  controller.requestStart();await confirmWithConsent(controller, config)
  const id=controller.snapshot().sessionId!
  for(let i=0;i<20;i++){
    await callbacks.audioFrame?.('mic',pcm,{startSample:i*1600})
    await callbacks.audioFrame?.('system',pcm,{startSample:i*1600})
  }
  expect(saved).toHaveLength(40);expect(saved.every(p=>p.equals(pcm))).toBe(true)
  expect(windows).toHaveLength(1);expect(windows[0].source).toBe('system')
  const final=segment(id);callbacks.transcript({...final,isFinal:false});callbacks.transcript(final)
  expect(controller.snapshot().segments).toEqual([final])
  expect(controller.snapshot().speakerAssignments?.segment.speakerId).toBe('unknown')
  receive(windows[0],{type:'evidence',requestId:1,embedding:vector(0),spans:[[0,32000]],speechMs:2000,inferenceMs:50})
  expect(controller.snapshot().segments).toEqual([final])
  expect(controller.snapshot().speakerAssignments?.segment.speakerId).toMatch(/^spk-/)
  expect(store.transcript(id)[0].text).toBe(final.text)
  await controller.stop()
})
