import { useEffect, useState } from 'react'
import type { MeetingCommand, MeetingDetail } from '../../../shared/meetings'
import type { SpeakerCommand } from '../../../shared/diarization'

export function SpeakerManagement({detail,command,busy}:{detail:MeetingDetail;command:(value:MeetingCommand)=>Promise<unknown>;busy:boolean}) {
  const speakers=detail.diarization?.speakers.filter(s=>!s.mergedInto)??[]
  const [names,setNames]=useState<Record<string,string>>({})
  const [merge,setMerge]=useState<Record<string,string>>({})
  const signature=JSON.stringify(speakers.map(s=>[s.id,s.displayName]))
  useEffect(()=>{setNames(Object.fromEntries(speakers.map(s=>[s.id,s.displayName])))},[detail.meeting.id,signature])
  function send(value:SpeakerCommand){void command({type:'diarization',id:detail.meeting.id,command:value})}
  return <section className="speaker-management" aria-label="Speaker management">
    <h3>Meeting speakers</h3>
    {detail.diarization?.message && <p className="muted" role="status">{detail.diarization.message}</p>}
    <p className="muted">Saved audio uses full-recording speaker analysis when the Speaker diarization model is installed. Live labels are provisional. Tentative labels need more speech. Short, mixed or uncertain speech stays Unknown. Corrections change labels only.</p>
    {!speakers.length && <p>No individual speakers identified yet.</p>}
    {speakers.map(s=><div key={s.id} className="speaker-controls">
      <form className="meeting-edit" onSubmit={e=>{e.preventDefault();send({action:'rename',speakerId:s.id,name:names[s.id]??s.displayName})}}>
        <label>{s.source==='mic'?'Room microphone':'Remote audio'} · {s.status}
          <input aria-label={'Name for '+s.displayName} required maxLength={160} disabled={busy} value={names[s.id]??s.displayName} onChange={e=>setNames({...names,[s.id]:e.target.value})}/>
        </label><button disabled={busy}>Save speaker name</button>
      </form>
      <form className="meeting-edit" onSubmit={e=>{e.preventDefault();if(merge[s.id])send({action:'merge',speakerId:s.id,targetId:merge[s.id]})}}>
        <label>Merge {s.displayName} into<select aria-label={'Merge '+s.displayName+' into'} value={merge[s.id]??''} disabled={busy} onChange={e=>setMerge({...merge,[s.id]:e.target.value})}>
          <option value="">Choose the same person</option>{speakers.filter(other=>other.id!==s.id&&other.source===s.source).map(other=><option key={other.id} value={other.id}>{other.displayName}</option>)}
        </select></label><button disabled={busy||!merge[s.id]}>Merge speakers</button>
      </form>
    </div>)}
    <button disabled={busy||!detail.diarization?.canUndo} onClick={()=>send({action:'undo'})}>Undo last speaker change</button>
    <button disabled={busy||!detail.diarization?.microphoneMode||!['completed','interrupted','error'].includes(detail.meeting.recordingStatus)} onClick={()=>send({action:'refine'})}>Refine saved speaker labels</button>
  </section>
}

export function SpeakerCorrection({detail,segmentId,command,busy}:{detail:MeetingDetail;segmentId:string;command:(value:MeetingCommand)=>Promise<unknown>;busy:boolean}) {
  const segment=detail.transcript.find(s=>s.id===segmentId)!
  const assignment=detail.diarization?.assignments[segmentId]
  const speakers=detail.diarization?.speakers.filter(s=>!s.mergedInto&&s.source===segment.source)??[]
  return <label className="speaker-correction">Speaker {assignment?.status==='tentative'?'(tentative)':assignment?.status==='manual'?'(corrected)':''}
    <select aria-label={'Correct speaker at '+segment.startMs+' milliseconds'} disabled={busy} value={assignment?.speakerId??'unknown'}
      onChange={e=>void command({type:'diarization',id:detail.meeting.id,command:{action:'correct',segmentId,speakerId:e.target.value}})}>
      <option value="unknown">Unknown</option>
      {segment.source==='mic' && detail.diarization?.microphoneMode==='isolated' && <option value="you">You</option>}
      {speakers.map(s=><option key={s.id} value={s.id}>{s.displayName}</option>)}
    </select>
  </label>
}
