import {useState} from 'react'
import type {MeetingCommand,MeetingDetail} from '../../../shared/meetings'
export function EnhanceTranscript({detail,command,busy}:{detail:MeetingDetail;command:(value:MeetingCommand)=>Promise<unknown>;busy:boolean}){
  const [model,setModel]=useState<'small'|'large-v3'>('large-v3')
  const state=detail.enhancement,running=state?.versions.find(v=>v.status==='processing'),failed=state?.versions.filter(v=>v.status==='failed').at(-1)
  return <div className="intelligence-toolbar">
    <label>Enhancement model <select aria-label="Enhancement model" value={model} disabled={busy||!!running} onChange={e=>setModel(e.target.value as typeof model)}><option value="large-v3">Whisper large-v3 · higher accuracy</option><option value="small">Whisper Small · faster</option></select></label>
    <span title={state?.reason || 'Create an enhanced transcript from saved audio; the original stays available.'}>
      <button disabled={busy || !state?.canStart} onClick={()=>void command({type:'enhancement',id:detail.meeting.id,action:'start',model})}>Enhance Transcript</button>
    </span>
    {state?.reason==='audio file not found'&&<span role="status">audio file not found</span>}
    {!!state?.versions.length&&<label>Transcript version <select aria-label="Transcript version" value={state.selectedVersionId ?? ''} disabled={busy||detail.meeting.notesStatus==='processing'} onChange={event=>void command({type:'enhancement',id:detail.meeting.id,action:'select',versionId:event.target.value})}>
      {state.versions.filter(v=>v.status==='completed').map(v=><option key={v.id} value={v.id}>{v.kind==='original'?'Original (Live — '+v.model+')':'Enhanced (Whisper — '+v.model+')'+(v.sourceUnknown?' — source unknown':'')}</option>)}
    </select></label>}
    {running&&<><p role="status">Enhancing: {Math.floor(running.processedSeconds)} / {Math.ceil(running.totalSeconds)} audio seconds processed</p><button disabled={busy} onClick={()=>void command({type:'enhancement',id:detail.meeting.id,action:'cancel'})}>Cancel enhancement</button></>}
    {failed&&!running&&<p role="alert">{failed.error} <button disabled={busy||!state?.canStart} onClick={()=>void command({type:'enhancement',id:detail.meeting.id,action:'start',model})}>Retry enhancement</button></p>}
  </div>
}
