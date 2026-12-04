import type { MeetingStore } from '../db/repository'
import type { TranscriptSegment } from '../../shared/contracts'
import { speakerCommandSchema, type Attribution, type DiarizationView, type SpeakerCommand, type SpeakerTurn } from '../../shared/diarization'
import { alignSpeaker, SpeakerRegistry, unknown, type Speaker } from './registry'

export class DiarizationStore {
  constructor(readonly store:MeetingStore,readonly id:string) {}
  start(microphoneMode:'isolated'|'shared'):void {
    this.store.db.prepare('INSERT OR IGNORE INTO diarization_sessions(meetingId,microphoneMode) VALUES (?,?)').run(this.id,microphoneMode)
  }
  message(message:string):void {this.store.db.prepare('UPDATE diarization_sessions SET message=? WHERE meetingId=?').run(message,this.id)}
  registry():SpeakerRegistry {
    const rows=this.store.db.prepare('SELECT id,displayName,source,status,centroid,observations,mergedInto FROM voice_speakers WHERE meetingId=? ORDER BY rowid').all(this.id) as (Omit<Speaker,'centroid'>&{centroid:string})[]
    return new SpeakerRegistry(rows.map(r=>({...r,centroid:JSON.parse(r.centroid)})))
  }
  saveRegistry(registry:SpeakerRegistry):void {
    const insert=this.store.db.prepare(`INSERT INTO voice_speakers VALUES (@meetingId,@id,@displayName,@source,@status,@centroid,@observations,@mergedInto)
      ON CONFLICT(meetingId,id) DO UPDATE SET status=excluded.status,centroid=excluded.centroid,observations=excluded.observations`)
    for(const s of registry.speakers)insert.run({...s,meetingId:this.id,centroid:JSON.stringify(s.centroid)})
  }
  turns(source:'mic'|'system',startMs:number,endMs:number):SpeakerTurn[] {
    return this.store.db.prepare(`SELECT source,startMs,endMs,speakerId,confidence,status FROM speaker_turns
      WHERE meetingId=? AND source=? AND startMs<? AND endMs>?`).all(this.id,source,endMs,startMs) as SpeakerTurn[]
  }
  attribution(segment:Pick<TranscriptSegment,'id'|'source'|'startMs'|'endMs'>):Attribution {
    const saved=this.store.db.prepare('SELECT speakerId,confidence,status FROM speaker_assignments WHERE meetingId=? AND segmentId=?').get(this.id,segment.id) as Attribution|undefined
    if(saved?.status==='manual')return saved
    const correction=alignSpeaker(segment,this.turns(segment.source,segment.startMs,segment.endMs).filter(turn=>turn.status==='manual'))
    if(correction.status==='manual')return correction
    const mode=this.store.db.prepare('SELECT microphoneMode FROM diarization_sessions WHERE meetingId=?').get(this.id) as {microphoneMode:string}|undefined
    if(segment.source==='mic' && mode?.microphoneMode==='isolated')return {speakerId:'you',confidence:1,status:'confirmed'}
    return alignSpeaker(segment,this.turns(segment.source,segment.startMs,segment.endMs))
  }
  assign(segment:Pick<TranscriptSegment,'id'|'source'|'startMs'|'endMs'>):Attribution {
    const value=this.attribution(segment)
    this.store.db.prepare(`INSERT INTO speaker_assignments VALUES (?,?,?,?,?) ON CONFLICT(meetingId,segmentId)
      DO UPDATE SET speakerId=excluded.speakerId,confidence=excluded.confidence,status=excluded.status WHERE speaker_assignments.status!='manual'`)
      .run(this.id,segment.id,value.speakerId,value.confidence,value.status)
    return value
  }
  evidence(turns:SpeakerTurn[],registry:SpeakerRegistry):Record<string,Attribution> {
    const updates:Record<string,Attribution>={}
    this.store.db.transaction(()=>{
      this.saveRegistry(registry)
      for(const speaker of registry.speakers)if(speaker.status==='confirmed'){
        this.store.db.prepare("UPDATE speaker_turns SET status='confirmed' WHERE meetingId=? AND speakerId=? AND status='tentative'").run(this.id,speaker.id)
        const previous=this.store.db.prepare("SELECT segmentId,speakerId,confidence FROM speaker_assignments WHERE meetingId=? AND speakerId=? AND status='tentative'").all(this.id,speaker.id) as (Attribution&{segmentId:string})[]
        this.store.db.prepare("UPDATE speaker_assignments SET status='confirmed' WHERE meetingId=? AND speakerId=? AND status='tentative'").run(this.id,speaker.id)
        for(const a of previous)updates[a.segmentId]={speakerId:a.speakerId,confidence:a.confidence,status:'confirmed'}
      }
      const insert=this.store.db.prepare('INSERT INTO speaker_turns(meetingId,source,startMs,endMs,speakerId,confidence,status) VALUES (?,?,?,?,?,?,?)')
      for(const t of turns){
        insert.run(this.id,t.source,t.startMs,t.endMs,t.speakerId,t.confidence,t.status)
        const segments=this.store.db.prepare('SELECT id,source,startMs,endMs FROM transcript_segments WHERE meetingId=? AND source=? AND startMs<? AND endMs>?').all(this.id,t.source,t.endMs,t.startMs) as TranscriptSegment[]
        for(const s of segments)updates[s.id]=this.assign(s)
      }
    })()
    return updates
  }
  view():DiarizationView {
    const speakers=this.registry().speakers.map(({centroid:_c,observations:_o,...s})=>s)
    const rows=this.store.db.prepare('SELECT segmentId,speakerId,confidence,status FROM speaker_assignments WHERE meetingId=?').all(this.id) as (Attribution&{segmentId:string})[]
    const session=this.store.db.prepare('SELECT message,microphoneMode FROM diarization_sessions WHERE meetingId=?').get(this.id) as {message:string;microphoneMode:'isolated'|'shared'}|undefined
    return {speakers,assignments:Object.fromEntries(rows.map(({segmentId,...a})=>[segmentId,a])),message:session?.message??'',microphoneMode:session?.microphoneMode,
      canUndo:!!this.store.db.prepare('SELECT 1 FROM speaker_edits WHERE meetingId=? LIMIT 1').get(this.id)}
  }
  edit(input:SpeakerCommand):void {
    const command=speakerCommandSchema.parse(input), db=this.store.db
    if(command.action==='refine')throw new Error('Use the asynchronous refinement service.')
    this.store.meeting(this.id)
    db.transaction(()=>{
      if(command.action==='undo'){
        const edit=db.prepare('SELECT id,snapshot FROM speaker_edits WHERE meetingId=? ORDER BY id DESC LIMIT 1').get(this.id) as {id:number;snapshot:string}|undefined
        if(!edit)return
        const snapshot=JSON.parse(edit.snapshot) as {speakers:Speaker[];assignments:(Attribution&{segmentId:string})[];turns:({id:number}&SpeakerTurn)[];refinement?:boolean;selectedVersionId?:string;operation?:SpeakerCommand}
        // Restore metadata only. Audio and recognized text are never part of undo.
        const operation=snapshot.operation
        if(operation?.action==='rename'){
          const prior=snapshot.speakers.find(s=>s.id===operation.speakerId)!
          db.prepare('UPDATE voice_speakers SET displayName=? WHERE meetingId=? AND id=?').run(prior.displayName,this.id,prior.id)
          db.prepare('DELETE FROM speaker_edits WHERE id=?').run(edit.id)
          return
        }
        if(operation?.action==='correct'){
          const prior=snapshot.assignments.find(a=>a.segmentId===operation.segmentId)!
          db.prepare('UPDATE speaker_assignments SET speakerId=?,confidence=?,status=? WHERE meetingId=? AND segmentId=?').run(prior.speakerId,prior.confidence,prior.status,this.id,prior.segmentId)
          db.prepare('DELETE FROM speaker_edits WHERE id=?').run(edit.id)
          return
        }
        for(const s of snapshot.speakers)db.prepare('UPDATE voice_speakers SET displayName=?,mergedInto=? WHERE meetingId=? AND id=?').run(s.displayName,s.mergedInto,this.id,s.id)
        for(const a of snapshot.assignments)db.prepare('UPDATE speaker_assignments SET speakerId=?,confidence=?,status=? WHERE meetingId=? AND segmentId=?').run(a.speakerId,a.confidence,a.status,this.id,a.segmentId)
        if(snapshot.refinement){
          if(snapshot.selectedVersionId)db.prepare('UPDATE transcript_selection SET versionId=? WHERE meetingId=?').run(snapshot.selectedVersionId,this.id)
          db.prepare('DELETE FROM voice_speakers WHERE meetingId=?').run(this.id)
          this.saveRegistry(new SpeakerRegistry(snapshot.speakers))
          db.prepare('DELETE FROM speaker_turns WHERE meetingId=?').run(this.id)
          for(const t of snapshot.turns)db.prepare('INSERT INTO speaker_turns(meetingId,source,startMs,endMs,speakerId,confidence,status) VALUES (?,?,?,?,?,?,?)').run(this.id,t.source,t.startMs,t.endMs,t.speakerId,t.confidence,t.status)
        }else for(const t of snapshot.turns)db.prepare('UPDATE speaker_turns SET speakerId=? WHERE meetingId=? AND id=?').run(t.speakerId,this.id,t.id)
        db.prepare('DELETE FROM speaker_edits WHERE id=?').run(edit.id)
        return
      }
      const registry=this.registry()
      const find=(id:string)=>registry.speakers.find(s=>s.id===id&&!s.mergedInto)
      if(command.action!=='correct' && !find(command.speakerId))throw new Error('Speaker was not found.')
      if(command.action==='correct'){
        const segment=db.prepare('SELECT source FROM transcript_segments WHERE meetingId=? AND id=?').get(this.id,command.segmentId) as {source:string}|undefined
        if(!segment)throw new Error('Transcript segment was not found.')
        const mode=db.prepare('SELECT microphoneMode FROM diarization_sessions WHERE meetingId=?').get(this.id) as {microphoneMode:string}|undefined
        if(command.speakerId==='you' && (segment.source!=='mic'||mode?.microphoneMode!=='isolated'))throw new Error('You is only available for an isolated microphone.')
        if(!['you','unknown'].includes(command.speakerId) && find(command.speakerId)?.source!==segment.source)throw new Error('Choose a speaker from this audio source.')
        db.prepare('INSERT OR IGNORE INTO speaker_assignments VALUES (?,?,?,?,?)').run(this.id,command.segmentId,unknown.speakerId,0,'unknown')
      }
      if(command.action==='merge'){
        const a=find(command.speakerId)!,b=find(command.targetId)
        if(!b||a.id===b.id||a.source!==b.source)throw new Error('Choose two different speakers from the same source.')
      }
      const snapshot={operation:command,speakers:registry.speakers,assignments:db.prepare('SELECT segmentId,speakerId,confidence,status FROM speaker_assignments WHERE meetingId=?').all(this.id),turns:db.prepare('SELECT id,speakerId FROM speaker_turns WHERE meetingId=?').all(this.id)}
      db.prepare('INSERT INTO speaker_edits(meetingId,snapshot) VALUES (?,?)').run(this.id,JSON.stringify(snapshot))
      db.prepare('DELETE FROM speaker_edits WHERE meetingId=? AND id NOT IN (SELECT id FROM speaker_edits WHERE meetingId=? ORDER BY id DESC LIMIT 10)').run(this.id,this.id)
      if(command.action==='rename')db.prepare('UPDATE voice_speakers SET displayName=? WHERE meetingId=? AND id=?').run(command.name,this.id,command.speakerId)
      else if(command.action==='merge'){
        db.prepare('UPDATE voice_speakers SET mergedInto=? WHERE meetingId=? AND (id=? OR mergedInto=?)').run(command.targetId,this.id,command.speakerId,command.speakerId)
        db.prepare('UPDATE speaker_assignments SET speakerId=? WHERE meetingId=? AND speakerId=?').run(command.targetId,this.id,command.speakerId)
        db.prepare('UPDATE speaker_turns SET speakerId=? WHERE meetingId=? AND speakerId=?').run(command.targetId,this.id,command.speakerId)
      }else db.prepare("UPDATE speaker_assignments SET speakerId=?,confidence=1,status='manual' WHERE meetingId=? AND segmentId=?").run(command.speakerId,this.id,command.segmentId)
    })()
  }
}
