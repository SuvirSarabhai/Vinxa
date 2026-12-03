import { useEffect,useState } from 'react'
import type { AudioImportCommand,AudioImportView } from '../../../shared/audio-import'
import { transcriptExport } from '../../../shared/audio-import'
import { timestamp } from './session'
export function AudioToTranscript(){
  const [view,setView]=useState<AudioImportView|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  useEffect(()=>{
    let active=true,pending=false
    const refresh=async()=>{if(pending)return;pending=true;try{const value=await window.vinxaAudioImport.command({type:'view'});if(active)setView(value)}catch(e){if(active)setError(String(e))}finally{pending=false}}
    void refresh();const timer=setInterval(()=>void refresh(),1000)
    return()=>{active=false;clearInterval(timer)}
  },[])
  async function run(command:AudioImportCommand){setBusy(true);setError('');setMessage('');try{setView(await window.vinxaAudioImport.command(command))}catch(e){setError((e instanceof Error?e.message:String(e)).replace(/^Error invoking remote method '[^']+': Error: /,''))}finally{setBusy(false)}}
  const processing=view?.status==='processing',disabled=busy||processing
  return <section className="panel audio-import-tool" aria-label="Audio-to-Transcript">
    <h2>Audio-to-Transcript</h2><p>Upload an existing audio recording and generate its transcript using Vinxa's transcription engine.</p>
    <p className="field-help">Supported: WAV, mono, 16 kHz, 16-bit PCM. Up to one hour / 116 MB.</p>
    <p>{view?.mode==='online'?'Online: this recording will be sent to Deepgram.':'Offline: this recording will be processed on this computer.'} Change transcription settings in Speech settings below.</p>
    <div className="audio-import-upload"><button disabled={disabled} onClick={()=>void run({type:'choose'})}>{view?.file?'Change file':'Upload Audio'}</button>
      {view?.file && <><strong>{view.file.name}</strong><span>{(view.file.size/1024/1024).toFixed(2)} MB · {timestamp(view.file.durationMs)}</span><button disabled={disabled} onClick={()=>void run({type:'clear'})}>Remove file</button></>}
    </div>
    <div className="intelligence-toolbar"><button className="primary" disabled={disabled||!view?.file} onClick={()=>void run({type:'generate'})}>{view?.status==='failed'?'Retry transcription':'Generate Transcript'}</button>
      {processing && <button disabled={busy} onClick={()=>void run({type:'cancel'})}>Cancel transcription</button>}</div>
    <p role="status">{view?.message}{processing&&view?.processedSeconds!==null&&` ${Math.floor(view!.processedSeconds!)} / ${Math.ceil((view?.file?.durationMs??0)/1000)} audio seconds ${view?.mode==='online'?'sent':'processed'}.`}</p>
    {error&&<p className="error" role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {!!view?.segments.length && <>
      <h3>Transcript · {view.file?.name}</h3><small>{view.model}</small>
      <div className="intelligence-toolbar">
        <button onClick={()=>void navigator.clipboard.writeText(transcriptExport(view.segments,'txt')).then(()=>setMessage('Transcript copied.')).catch(()=>setError('Copy failed. Use TXT export instead.'))}>Copy Transcript</button>
        {(['txt','srt','vtt'] as const).map(format=><button key={format} disabled={disabled||(format!=='txt'&&view.segments.some(s=>s.endMs<=s.startMs))} onClick={()=>void run({type:'export',format})}>Export {format.toUpperCase()}</button>)}
        <button disabled={disabled||!!view.savedMeetingId} onClick={()=>void run({type:'save'})}>Save as Meeting</button>
        {view.savedMeetingId&&<button onClick={()=>void window.vinxaPhase5.request({type:'open-passage',id:view.savedMeetingId!,atMs:0}).catch(e=>setError(String(e)))}>Open saved meeting</button>}
        <button disabled={disabled} onClick={()=>void run({type:'choose'})}>Generate Another Transcript</button><button disabled={disabled} onClick={()=>void run({type:'clear'})}>Clear Current Result</button>
      </div>
      <div className="import-transcript" tabIndex={0}>{view.segments.map(s=><article className="segment" key={s.id}><time>{timestamp(s.startMs)}</time><p>{s.text}</p></article>)}</div>
    </>}
  </section>
}
