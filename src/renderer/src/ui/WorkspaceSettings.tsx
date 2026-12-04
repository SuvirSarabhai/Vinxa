import { useCallback, useEffect, useState } from 'react'
import type { WorkspaceRequest, WorkspaceView } from '../../../shared/workspace'
import { LoadingIndicator, useModuleLoading } from './Loading'

function bytes(value:number):string{return value<1024?value+' B':value<1024**2?(value/1024).toFixed(1)+' KiB':value<1024**3?(value/1024**2).toFixed(1)+' MiB':(value/1024**3).toFixed(2)+' GiB'}
const errorText=(error:unknown)=>(error instanceof Error?error.message:'Workspace operation failed.').replace(/^Error invoking remote method '[^']+': Error: /,'')

export function WorkspaceSettings({section='storage'}:{section?:'storage'|'diagnostics'|'reset'}={}){
  const [view,setView]=useState<WorkspaceView>(),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false)
  const [days,setDays]=useState(0),[confirmation,setConfirmation]=useState('')
  useModuleLoading(section!=='reset'&&!view&&!error,'Loading workspace diagnostics and storage…')
  useEffect(()=>{if(section==='reset')return undefined;let active=true;void window.vinxaPhase5.request({type:'workspace',request:{action:'inspect'}}).then(result=>{if(active&&result.workspace){setView(result.workspace);setDays(result.workspace.retentionDays)}}).catch(error=>{if(active)setError(errorText(error))});return()=>{active=false}},[section])
  async function run(request:WorkspaceRequest){
    if(busy)return;setBusy(true);setError('');setMessage('')
    try{const result=await window.vinxaPhase5.request({type:'workspace',request});setMessage(result.message);if(result.workspace)setView(result.workspace)}catch(error){setError(errorText(error))}finally{setBusy(false)}
  }
  const feedback=<>{error&&<p className="error" role="alert">{error}</p>}{message&&<p className="notice" role="status">{message}</p>}{busy&&<LoadingIndicator label="Updating workspace settings…"/>}</>
  if(section==='reset')return <div>{feedback}<details className="panel settings-danger"><summary>Reset application data</summary><p>Removes managed meetings, settings, credentials, consent records and backups on next launch, including known custom recording folders. Exported copies and downloaded models remain. This cannot be undone.</p>
    <label>Type DELETE ALL VINXA DATA<input type="text" autoComplete="off" value={confirmation} disabled={busy} onChange={event=>setConfirmation(event.target.value)}/></label>
    <div className="form-actions"><button disabled={busy||confirmation!=='DELETE ALL VINXA DATA'} onClick={()=>void run({action:'reset',confirmation:'DELETE ALL VINXA DATA'})}>Review full profile reset</button></div>
  </details></div>
  if(section==='diagnostics')return <section className="panel support-diagnostics" aria-labelledby="support-diagnostics"><h2 id="support-diagnostics">Diagnostics and support</h2>
    <p>Share a safe status report when troubleshooting. Reports exclude transcripts, keys, titles, hotwords, device identifiers and file paths.</p>{feedback}
    {view&&<><p className="settings-readout">Vinxa {view.version} · {view.totalMeetings} meetings</p><p><strong>Local diarization: {view.diarization.ready?'Configured':'Not ready'}</strong> — {view.diarization.message}</p><details className="settings-details"><summary>Preview diagnostics</summary><pre className="diagnostics-preview">{view.diagnostics}</pre></details></>}
    <div className="form-actions"><button disabled={busy} onClick={()=>void run({action:'copy-diagnostics'})}>Copy diagnostics</button><button disabled={busy} onClick={()=>void run({action:'inspect'})}>Refresh diagnostics</button></div>
    <details className="settings-details"><summary>Recovery tools</summary><div className="form-actions"><button disabled={busy} onClick={()=>void run({action:'restart-speech'})}>Restart local speech engine</button><button disabled={busy} onClick={()=>void run({action:'microphone-privacy'})}>Windows microphone permissions</button></div></details>
  </section>
  return <div className="storage-settings">
    {feedback}
    <section className="panel"><h2>Storage usage</h2><p className="muted">Your recordings, saved meetings and model files.</p>
      {view&&<><dl className="workspace-storage"><dt>Meeting folders</dt><dd>{bytes(view.storage.audioBytes)}</dd><dt>Database and journals</dt><dd>{bytes(view.storage.databaseBytes)}</dd><dt>Speech and AI models</dt><dd>{bytes(view.storage.modelBytes)}</dd><dt>Migration backups</dt><dd>{bytes(view.storage.backupBytes)}</dd><dt>Other profile files</dt><dd>{bytes(view.storage.otherBytes)}</dd></dl>
      <details className="settings-details"><summary>What these totals include</summary><p>Logical file sizes, cached for up to ten seconds. Includes known recording folders, standard speech caches, configured Ollama model root and speaker ONNX files. Linked folders, separate runtime packages and unconfigured model locations are excluded. {view.storage.skippedLinks} linked entries skipped.</p></details></>}
      <div className="form-actions"><button disabled={busy} onClick={()=>void run({action:'inspect'})}>Refresh storage</button><button disabled={busy} onClick={()=>void run({action:'export-all'})}>Export all meeting text</button></div>
    </section>
    <section className="panel"><h2>Automatic retention</h2><p className="muted">Off by default. Preview older completed meetings before enabling daily cleanup.</p>
      {view?.retentionError&&<p role="alert" className="error">{view.retentionError}</p>}
      <label>Keep meetings for days<input type="number" min="0" max="3650" value={days} disabled={busy} onChange={event=>{setDays(Number(event.target.value));setView(previous=>previous&&({...previous,preview:undefined}))}}/></label>
      <p className="field-help">Use 0 to disable retention. Exported copies remain. App migration backups containing deleted meetings are removed too.</p>
      <div className="form-actions"><button disabled={busy||!Number.isInteger(days)||days<1||days>3650} onClick={()=>void run({action:'retention-preview',days})}>Preview retention</button><button disabled={busy||!Number.isInteger(days)||days<0||days>3650||days>0&&!view?.preview} onClick={()=>void run({action:'retention-save',days,token:view?.preview?.token})}>{days?'Enable confirmed retention':'Disable retention'}</button></div>
      {view?.preview&&<p role="status">{view.preview.count} completed meetings would be deleted. Preview expires after five minutes.</p>}
    </section>
  </div>
}

export function LibraryStorageMetrics(){
  const [view,setView]=useState<WorkspaceView>(),[error,setError]=useState('')
  const refresh=useCallback(async()=>{try{const result=await window.vinxaPhase5.request({type:'workspace',request:{action:'inspect'}});setView(result.workspace);setError('')}catch{setError('Storage totals could not be refreshed. Open Settings to retry.')}},[])
  useEffect(()=>{let active=true,timer:ReturnType<typeof setTimeout>|undefined
    const load=()=>{if(active)void refresh()};load()
    const off=window.vinxaMeetings.onChange(()=>{clearTimeout(timer);timer=setTimeout(load,1500)})
    return()=>{active=false;clearTimeout(timer);off()}
  },[refresh])
  return <p className="muted">{view?`${(view.recordedMs/3600_000).toFixed(2)} recorded hours · ${bytes(view.storage.audioBytes+view.storage.databaseBytes+view.storage.backupBytes+view.storage.otherBytes)} profile storage · ${bytes(view.storage.modelBytes)} model storage (up to 10s old)`:error||'Storage totals are being read…'}</p>
}
