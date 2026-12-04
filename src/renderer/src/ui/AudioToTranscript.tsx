import { useEffect,useRef,useState } from 'react'
import type { AudioImportCommand,AudioImportView } from '../../../shared/audio-import'
import { transcriptExport } from '../../../shared/audio-import'
import { timestamp } from './session'
import { ToolHeading } from './ToolsShared'
import { Icon } from './Icon'
import { openSettings } from './settings-navigation'
import { LoadingSpinner } from './Loading'
export function AudioToTranscript(){
  const [view,setView]=useState<AudioImportView|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  const revision=useRef(0), commandPending=useRef(false)
  useEffect(()=>{
    let active=true,pending=false
    const refresh=async()=>{if(pending||commandPending.current)return;pending=true;const current=revision.current;try{const value=await window.vinxaAudioImport.command({type:'view'});if(active&&current===revision.current)setView(value)}catch(e){if(active&&current===revision.current)setError(String(e))}finally{pending=false}}
    void refresh();const timer=setInterval(()=>void refresh(),1000)
    return()=>{active=false;clearInterval(timer)}
  },[])
  async function run(command:AudioImportCommand){if(commandPending.current)return;commandPending.current=true;revision.current++;setBusy(true);setError('');setMessage('');try{setView(await window.vinxaAudioImport.command(command))}catch(e){setError((e instanceof Error?e.message:String(e)).replace(/^Error invoking remote method '[^']+': Error: /,''))}finally{commandPending.current=false;setBusy(false)}}
  const processing=view?.status==='processing',disabled=busy||processing
  return <section className="panel tool-card audio-import-tool" aria-label="Audio-to-Transcript">
    <ToolHeading icon="mic" title="Audio-to-Transcript" description="Upload an existing audio recording and generate its transcript using Vinxa's transcription engine."/>
    <p className="tool-help">Supported: WAV, mono, 16 kHz, 16-bit PCM. Up to one hour / 116 MB.</p>
    <div className={'audio-import-upload'+(view?.file?' has-file':'')}>
      <Icon name={view?.file?'transcript':'upload'}/>
      {view?.file ? <><strong>{view.file.name}</strong><p>{(view.file.size/1024/1024).toFixed(2)} MB · {timestamp(view.file.durationMs)} · WAV</p><div className="tool-actions"><button disabled={disabled} onClick={()=>void run({type:'choose'})}>Change file</button><button disabled={disabled} onClick={()=>void run({type:'clear'})}>Remove file</button></div></> : <><h3>Choose an audio recording</h3><p>Browse for a WAV file on this computer.</p><button className="primary" disabled={disabled||!view} onClick={()=>void run({type:'choose'})}><Icon name="upload"/>Upload Audio</button></>}
    </div>
    <div className="tool-centered-action"><div className="tool-actions"><button className="primary" disabled={disabled||!view?.file} onClick={()=>void run({type:'generate'})}>{processing?<LoadingSpinner/>:<Icon name="transcript"/>}{view?.status==='failed'?'Retry transcription':'Generate Transcript'}</button>
      {processing && <button disabled={busy} onClick={()=>void run({type:'cancel'})}>Cancel transcription</button>}</div>
      {!view?.file&&<p className="tool-help">Choose a valid audio file to enable transcript generation.</p>}</div>
    <div className="tool-processing-mode"><Icon name="shield"/><p>{!view?'Loading transcription settings…':view.mode==='online'?'Online: this recording will be sent to Deepgram.':'Offline: this recording will be processed on this computer.'}{view?.model&&<span> Model: {view.model}.</span>}</p><button onClick={()=>openSettings('transcription')}>Speech settings</button></div>
    {view?.status!=='empty'&&<p className={view?.status==='failed'?'error':'tool-feedback'} role={view?.status==='failed'?'alert':'status'}>{view?.message}{processing&&view?.processedSeconds!==null&&` ${Math.floor(view!.processedSeconds!)} / ${Math.ceil((view?.file?.durationMs??0)/1000)} audio seconds ${view?.mode==='online'?'sent':'processed'}.`}</p>}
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
