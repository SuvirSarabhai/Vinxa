import type { RecordingBackend, BackendEvents } from '../../shared/phase2'
import type { TranscriptSegment } from '../../shared/contracts'
import type { Attribution, SpeakerTurn } from '../../shared/diarization'
import type { MeetingStore } from '../db/repository'
import { DiarizationStore } from './store'
import { unknown } from './registry'
import { DiarizationWorker, diarizationRuntime, type AudioWindow, type Evidence, type WorkerPort } from './worker'

type Factory=(receive:(window:AudioWindow,evidence:Evidence)=>void,status:(message:string)=>void)=>WorkerPort
/** Wraps only the existing recording callbacks; the STT backend is untouched. */
export function withDiarization(backend:RecordingBackend,store:MeetingStore,changed:()=>void,root:string,
  factory:Factory=(receive,status)=>new DiarizationWorker(()=>diarizationRuntime(root,process.resourcesPath),receive,status),
  deferLive:()=>boolean=()=>false) {
  let worker:WorkerPort|undefined, data:DiarizationStore|undefined, callbacks:BackendEvents|undefined
  let session:string|undefined, shared=false
  const buffers=new Map<'mic'|'system',{start:number;end:number;parts:Buffer[];bytes:number}>()
  const partials=new Map<string,TranscriptSegment>()
  const diagnosticSavedAt=new Map<string,number>()
  function publish(updates:Record<string,Attribution>):void {
    if(!data)return
    const speakers=data.registry().speakers.map(({centroid:_c,observations:_o,...s})=>s)
    callbacks?.speakerAssignments?.(updates,speakers)
  }
  const flush=(source:'mic'|'system')=>{
    const b=buffers.get(source);buffers.delete(source)
    if(b?.bytes)worker?.offer({source,startSample:b.start,pcm:Buffer.concat(b.parts,b.bytes),queuedAt:performance.now()})
  }
  const wrapped:RecordingBackend={
    get mode() { return backend.mode },bindOwner:o=>backend.bindOwner?.(o),onEngine:l=>backend.onEngine?.(l)??(()=>{}),
    async start(config,id,events,epoch){
      session=id;callbacks=events;shared=config.microphoneMode==='shared';buffers.clear();partials.clear();diagnosticSavedAt.clear()
      data=new DiarizationStore(store,id);data.start(shared?'shared':'isolated')
      const current=data
      const online = backend.mode === 'online'
      if (online && config.microphoneEnabled && !shared) {
        const registry = current.registry()
        if (!registry.speakers.some(s => s.id === 'you')) {
          registry.speakers.push({ id: 'you', displayName: 'Speaker 1', source: 'mic', status: 'confirmed', centroid: [], observations: 1, mergedInto: null })
          current.saveRegistry(registry)
        }
        publish({})
      }
      const deferred = deferLive() || online
      worker=(!deferred && (config.systemAudioEnabled || (config.microphoneEnabled && shared))) ? factory((window,e)=>{
        if(session!==id||data!==current)return
        try{
          const registry=current.registry()
          const attribution=e.embedding?registry.assign(e.embedding,window.source,e.speechMs):{...unknown}
          const spans=e.spans.filter(([a,b])=>b>a && b<=window.pcm.length/2)
          const turns:SpeakerTurn[]=spans.map(([a,b])=>({...attribution,source:window.source,startMs:Math.floor((window.startSample+a)/16),endMs:Math.floor((window.startSample+b)/16)}))
          const updates=current.evidence(turns,registry)
          for(const segment of partials.values())updates[segment.id]=current.attribution(segment)
          publish(updates);changed()
        }catch{current.message('Speaker labels could not be updated. Recording and transcription continue.');changed()}
      },message=>{if(session===id){current.message(message);events.notice(message);changed()}}) : undefined
      if(!worker)current.message(online ? 'Deepgram speaker labels are provisional voice identities. Rename or merge them in Library; resumed streams use fresh IDs.' : deferred ? 'Speaker analysis runs after small refinement. Personal microphone remains You; remote speakers are provisional.' : 'Personal microphone is labelled You; individual speaker inference is not needed.')
      try{await backend.start(config,id,{
        ...events,
        cloudSpeakerDiagnostics(value) {
          try {
            const now=performance.now()
            if(!diagnosticSavedAt.has(value.connectionId)||now-diagnosticSavedAt.get(value.connectionId)!>=1000||['closed','aborted','failed'].includes(value.state)){
              store.db.prepare("INSERT OR REPLACE INTO postprocess_chunks(meetingId,stage,key,value) VALUES(?,'cloud-speaker-diagnostics',?,?)")
                .run(id, value.connectionId, JSON.stringify(value))
              store.db.prepare("DELETE FROM postprocess_chunks WHERE meetingId=? AND stage='cloud-speaker-diagnostics' AND key NOT IN (SELECT key FROM postprocess_chunks WHERE meetingId=? AND stage='cloud-speaker-diagnostics' ORDER BY rowid DESC LIMIT 32)").run(id,id)
              diagnosticSavedAt.set(value.connectionId,now)
              if(diagnosticSavedAt.size>32)diagnosticSavedAt.delete(diagnosticSavedAt.keys().next().value!)
            }
          } catch { /* Diagnostic storage must never stop a recording. */ }
          events.cloudSpeakerDiagnostics?.(value)
        },
        audioFrame(source,pcm,metadata){
          // Begin the original durable write before doing bounded copy work.
          const saved=events.audioFrame?.(source,pcm,metadata)
          if(worker && (source==='system'||shared)){
            let b=buffers.get(source)
            if(b && b.end!==metadata.startSample){flush(source);b=undefined}
            if(!b){b={start:metadata.startSample,end:metadata.startSample,parts:[],bytes:0};buffers.set(source,b)}
            b.parts.push(Buffer.from(pcm));b.bytes+=pcm.length;b.end=metadata.startSample+pcm.length/2
            if(b.bytes>=64000)flush(source)
          }
          return saved??Promise.resolve()
        },
        sourceEnded(source,padding){
          const b=buffers.get(source)
          if(b && padding){const pcm=Buffer.concat(b.parts,b.bytes);b.parts=[pcm.subarray(0,Math.max(0,pcm.length-padding*2))];b.bytes=b.parts[0].length}
          flush(source);return events.sourceEnded?.(source,padding)??Promise.resolve()
        },
        transcript(segment){
          events.transcript(segment) // Preserve exact text, timestamps and final handling.
          try{
            if (online) {
              const speakerId = segment.speakerId ?? 'unknown'
              if (!segment.text.trim()) return
              const registry = current.registry()
              if (speakerId.startsWith('dg-') && !registry.speakers.some(s => s.id === speakerId)) {
                registry.speakers.push({ id: speakerId, displayName: 'Speaker ' + (registry.speakers.length + 1),
                  source: segment.source, status: 'confirmed', centroid: [], observations: 1, mergedInto: null })
                current.saveRegistry(registry)
              }
              const resolvedId = registry.speakers.find(s => s.id === speakerId)?.mergedInto ?? speakerId
              if (segment.isFinal) {
                const updates = current.evidence([{ source: segment.source, startMs: segment.startMs, endMs: segment.endMs,
                  speakerId: resolvedId, confidence: 0, status: 'tentative' }], registry)
                publish({ ...updates, [segment.id]: current.assign(segment) }); changed()
              } else publish({ [segment.id]: { speakerId: resolvedId, confidence: 0, status: 'tentative' } })
              return
            }
            if(segment.isFinal){partials.delete(segment.id);if(segment.text.trim())publish({[segment.id]:current.assign(segment)})}
            else {if(partials.size>=8)partials.delete(partials.keys().next().value!);partials.set(segment.id,segment);publish({[segment.id]:current.attribution(segment)})}
          }catch{current.message('Some speaker labels are unavailable; transcript is retained.')}
        }
      },epoch)}catch(error){await worker?.close();worker=undefined;session=undefined;throw error}
    },
    pause:()=>backend.pause(),resume:()=>backend.resume(),selectMicrophone:device=>backend.selectMicrophone?.(device)??Promise.reject(new Error('Microphone selection unavailable')),
    async stop(){try{await backend.stop()}finally{flush('mic');flush('system');await worker?.close();worker=undefined;session=undefined;buffers.clear();partials.clear()}},
    dispose(){void worker?.close();backend.dispose?.()}
  }
  return {backend:wrapped, refresh(id:string){if(data?.id===id){publish(data.view().assignments)}}}
}
