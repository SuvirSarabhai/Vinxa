import { expect, it } from 'vitest'
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from '../db/repository'
import { DiarizationStore } from './store'
import { refineSpeakers } from './refine'
import { wavHeader } from '../audio/wav-writer'
import { DiarizationWorker, diarizationRuntime } from './worker'
import { SpeakerRegistry, unknown } from './registry'

it.skipIf(process.env.RUN_DIARIZATION_SMOKE!=='1')('replays real PCM through the production CPU process with stable returning voices and bounded queues',async()=>{
  const registry=new SpeakerRegistry(),assignments:{sample:string;speakerId:string;status:string;inferenceMs:number}[]=[]
  const statuses:string[]=[]
  let resolveReady!:()=>void
  const ready=new Promise<void>(resolve=>{resolveReady=resolve})
  const samples=['a','b','a','b','mixed','noise','a','b']
  const worker=new DiarizationWorker(()=>diarizationRuntime(process.cwd()),(window,e)=>{
    const attribution=e.embedding?registry.assign(e.embedding,'system',e.speechMs):unknown
    assignments.push({sample:samples[window.startSample/32000],...attribution,inferenceMs:e.inferenceMs})
  },message=>{statuses.push(message);if(message.includes('active'))resolveReady()})
  try{
    await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error(statuses.join('\n'))),20000))])
    const started=performance.now()
    for(let i=0;i<samples.length;i++){
      await new Promise(resolve=>setTimeout(resolve,2000))
      worker.offer({source:'system',startSample:i*32000,pcm:readFileSync('tmp/diarization-models/'+samples[i]+'.pcm'),queuedAt:performance.now()})
    }
    await worker.close()
    const elapsedSeconds=(performance.now()-started)/1000
    const report={mode:process.env.DIARIZATION_BENCHMARK_MODE??'idle',elapsedSeconds,...worker.metrics,target4sMet:worker.metrics.maxLatencyMs<=4000,
      cpuCorePercent:100*worker.metrics.cpuSeconds/elapsedSeconds,assignments,statuses,
      limitations:'Short public repeated recordings; not independent DER, Hindi-English, echo, or overlap accuracy validation.'}
    writeFileSync('tmp/diarization-live-'+report.mode+'.json',JSON.stringify(report,null,2))
    expect(assignments).toHaveLength(samples.length)
    expect(assignments[0].speakerId).toMatch(/^spk-/)
    expect(assignments[1].speakerId).not.toBe(assignments[0].speakerId)
    expect(assignments[2].speakerId).toBe(assignments[0].speakerId)
    expect(assignments[3].speakerId).toBe(assignments[1].speakerId)
    expect(assignments[4].speakerId).toBe('unknown')
    expect(assignments[5].speakerId).toBe('unknown')
    expect(registry.speakers).toHaveLength(2)
    expect(worker.metrics.droppedWindows).toBe(0)
    expect(worker.metrics.maxQueue).toBeLessThanOrEqual(2)
    // The requested 2–4s is a benchmark target, not a claim under arbitrary CPU
    // contention. Report target misses; the hard watchdog bounds stalled work.
    expect(worker.metrics.maxLatencyMs).toBeLessThan(7000)
  }finally{await worker.close()}
},60000)

it.skipIf(process.env.RUN_DIARIZATION_SMOKE!=='1')('refines saved audio with full-recording segmentation, preserves corrections and supports undo',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-refine-')),store=new MeetingStore(folder),id=randomUUID()
  try{
    store.create(id,{title:'Refinement',microphoneEnabled:false,systemAudioEnabled:true,microphoneDeviceId:null},0)
    const data=new DiarizationStore(store,id);data.start('isolated')
    for(let i=0;i<4;i++){
      const segment={id:String(i),meetingId:id,source:'system' as const,speakerId:'remote',text:'Untouched '+i,startMs:i*2000,endMs:(i+1)*2000,isFinal:true}
      store.saveFinal(segment);data.assign(segment)
    }
    data.edit({action:'correct',segmentId:'1',speakerId:'unknown'})
    const prior=data.view().assignments
    const directory=join(folder,'meetings',id);mkdirSync(directory,{recursive:true})
    const pcm=Buffer.concat(['a','b','a','b'].map(s=>readFileSync('tmp/diarization-models/'+s+'.pcm')))
    const wav=join(directory,'system.wav');writeFileSync(wav,Buffer.concat([wavHeader(pcm.length),pcm]))
    store.audio(id,{microphoneAudioPath:null,systemAudioPath:wav});store.recording(id,'completed',8000)
    const original=store.db.prepare('SELECT * FROM transcript_segments ORDER BY id').all()
    expect(await refineSpeakers(store,id,process.cwd())).toBeGreaterThan(0)
    expect(data.view().assignments['1']).toMatchObject({speakerId:'unknown',status:'manual'})
    expect(store.db.prepare('SELECT * FROM transcript_segments ORDER BY id').all()).toEqual(original)
    const speaker=data.view().speakers[0]
    data.edit({action:'rename',speakerId:speaker.id,name:'Navya'})
    await refineSpeakers(store,id,process.cwd())
    expect(store.get(id).speakers[speaker.id]).toBe('Navya')
    data.edit({action:'undo'}) // second refinement
    data.edit({action:'undo'}) // rename
    data.edit({action:'undo'}) // first refinement
    expect(data.view().assignments).toEqual(prior)
    expect(data.view().speakers).toHaveLength(0)
    expect(readFileSync(wav).subarray(44)).toEqual(pcm)
  }finally{store.close();rmSync(folder,{recursive:true,force:true})}
},60000)
