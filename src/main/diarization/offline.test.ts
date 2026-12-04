import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from '../db/repository'
import { DiarizationStore } from './store'
import { SpeakerRegistry } from './registry'
import { clusterTurns, refineSpeakers } from './refine'
import { alignRefinedTranscript } from './aligned-transcript'
const fake=vi.hoisted(()=>({model:'',run:vi.fn()}))
vi.mock('./offline',async importOriginal=>({ ...await importOriginal<typeof import('./offline')>(),
  offlineRuntime:()=>({env:{VINXA_DIARIZATION_SEGMENTATION:fake.model,VINXA_DIARIZATION_EMBEDDING:fake.model}}),
  runOfflineDiarization:fake.run }))
const vector=(axis:number)=>Array.from({length:32},(_,i)=>Number(i===axis))
afterEach(()=>vi.clearAllMocks())

it('keeps returning cluster identities and names, without conflating distinct same-channel voices',()=>{
  const registry=new SpeakerRegistry()
  const input=[{startMs:0,endMs:500,speaker:3,embedding:vector(0)},
    {startMs:500,endMs:1000,speaker:7,embedding:vector(1)},{startMs:1000,endMs:1500,speaker:3}]
  const first=clusterTurns(registry,'system',input)
  expect(first[0].speakerId).toBe(first[2].speakerId)
  expect(first[0].speakerId).not.toBe(first[1].speakerId)
  registry.speakers[0].displayName='Navya'
  expect(clusterTurns(registry,'system',input)).toEqual(first)
  expect(registry.speakers).toHaveLength(2)
  expect(registry.speakers[0].displayName).toBe('Navya')
})

it('segments within one transcript row, aligns saved words, preserves corrections and supports undo',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-offline-')),store=new MeetingStore(folder),id=randomUUID()
  try {
    store.create(id,{title:'Speakers',microphoneEnabled:false,systemAudioEnabled:true,microphoneDeviceId:null},0)
    const data=new DiarizationStore(store,id);data.start('isolated')
    store.saveFinal({id:'row',meetingId:id,source:'system',speakerId:'remote',text:'Hello there',startMs:0,endMs:1000,isFinal:true})
    data.assign(store.originalTranscript(id)[0])
    const directory=join(folder,'meetings',id);mkdirSync(directory,{recursive:true})
    const wav=join(directory,'system.wav');writeFileSync(wav,'fixture');fake.model=wav
    store.audio(id,{microphoneAudioPath:null,systemAudioPath:wav});store.recording(id,'completed',1000)
    fake.run.mockResolvedValue([{startMs:0,endMs:500,speaker:0,embedding:vector(0)},
      {startMs:500,endMs:1000,speaker:1,embedding:vector(1)}])
    await refineSpeakers(store,id,folder)
    const result={version:1,model:'small',processingSeconds:1,sources:{system:{status:'completed',sampleCount:16000,warnings:[],
      segments:[{text:'Hello there',start_ms:0,end_ms:1000,words:[{text:'Hello',start_ms:0,end_ms:450},{text:'there',start_ms:550,end_ms:1000}]}]}}}
    store.db.prepare("INSERT INTO meeting_refinements(meetingId,status,config,result,message) VALUES (?,'completed','{}',?,'')").run(id,JSON.stringify(result))
    expect(alignRefinedTranscript(store,id)).toBe(true)
    const output=store.transcript(id)
    expect(output.map(s=>s.text)).toEqual(['Hello','there'])
    expect(output[0].speakerId).not.toBe(output[1].speakerId)
    expect(alignRefinedTranscript(store,id)).toBe(false)
    // Refining again while an enhanced version is selected must not write its
    // IDs into the original transcript's foreign-key constrained assignments.
    await refineSpeakers(store,id,folder)
    data.edit({action:'undo'});data.edit({action:'undo'})
    expect(store.transcript(id).map(s=>s.text)).toEqual(['Hello there'])
    data.edit({action:'correct',segmentId:'row',speakerId:'unknown'})
    await refineSpeakers(store,id,folder)
    expect(data.view().assignments.row).toMatchObject({speakerId:'unknown',status:'manual'})
    const before=data.view()
    fake.run.mockRejectedValue(new Error('failed'))
    await expect(refineSpeakers(store,id,folder)).rejects.toThrow('failed')
    expect(data.view()).toEqual(before)
  }finally{store.close();rmSync(folder,{recursive:true,force:true})}
})
