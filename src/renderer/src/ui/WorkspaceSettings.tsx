import { useCallback, useEffect, useState } from 'react'
import type { WorkspaceRequest, WorkspaceView } from '../../../shared/workspace'
import { LoadingIndicator, useModuleLoading } from './Loading'

function bytes(value:number):string{return value<1024?value+' B':value<1024**2?(value/1024).toFixed(1)+' KiB':value<1024**3?(value/1024**2).toFixed(1)+' MiB':(value/1024**3).toFixed(2)+' GiB'}
const errorText=(error:unknown)=>(error instanceof Error?error.message:'Workspace operation failed.').replace(/^Error invoking remote method '[^']+': Error: /,'')

export function WorkspaceSettings(){
  const [view,setView]=useState<WorkspaceView>(),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false)
  const [days,setDays]=useState(0),[confirmation,setConfirmation]=useState('')
  useModuleLoading(!view&&!error,'Loading workspace diagnostics and storage…')
  useEffect(()=>{let active=true;void window.vinxaPhase5.request({type:'workspace',request:{action:'inspect'}}).then(result=>{if(active&&result.workspace){setView(result.workspace);setDays(result.workspace.retentionDays)}}).catch(error=>{if(active)setError(errorText(error))});return()=>{active=false}},[])
  async function run(request:WorkspaceRequest){
    if(busy)return;setBusy(true);setError('');setMessage('')
    try{const result=await window.vinxaPhase5.request({type:'workspace',request});setMessage(result.message);if(result.workspace)setView(result.workspace)}catch(error){setError(errorText(error))}finally{setBusy(false)}
  }
  return <section className="panel" aria-labelledby="workspace-settings"><h2 id="workspace-settings">Storage and diagnostics</h2>
    {error&&<p className="error" role="alert">{error}</p>}{message&&<p className="notice" role="status">{message}</p>}{busy&&<LoadingIndicator label="Updating workspace settings…"/>}
    {view&&<>
      <p>Vinxa {view.version} · {view.totalMeetings} meetings · {(view.recordedMs/3600_000).toFixed(2)} recorded hours · {view.pendingActions} pending actions</p>
      <dl className="workspace-storage"><dt>Meeting folders (audio and metadata)</dt><dd>{bytes(view.storage.audioBytes)}</dd><dt>Database and journals</dt><dd>{bytes(view.storage.databaseBytes)}</dd><dt>Speech, speaker and Ollama model storage</dt><dd>{bytes(view.storage.modelBytes)}</dd><dt>Migration backups</dt><dd>{bytes(view.storage.backupBytes)}</dd><dt>Other profile files and app cache</dt><dd>{bytes(view.storage.otherBytes)}</dd></dl>
      <p className="field-help">Logical file sizes, cached for up to ten seconds; linked folders are not followed. Includes standard speech caches, packaged model folder, configured Ollama model root and speaker ONNX files. Separate runtime packages and custom unconfigured model locations are excluded. {view.storage.skippedLinks} linked entries skipped.</p>
      <p><strong>Local diarization: {view.diarization.ready?'Configured':'Not ready'}</strong> — {view.diarization.message}</p>
      <details><summary>Diagnostics (no transcripts or keys)</summary><pre className="diagnostics-preview">{view.diagnostics}</pre></details>
    </>}
    <div className="form-actions"><button disabled={busy} onClick={()=>void run({action:'inspect'})}>Refresh diagnostics</button><button disabled={busy} onClick={()=>void run({action:'copy-diagnostics'})}>Copy diagnostics</button><button disabled={busy} onClick={()=>void run({action:'restart-speech'})}>Restart local speech engine</button><button disabled={busy} onClick={()=>void run({action:'microphone-privacy'})}>Windows microphone permissions</button><button disabled={busy} onClick={()=>void run({action:'export-all'})}>Export all meeting text</button></div>
    <h3>Automatic retention</h3><p>Off by default. Completed meetings older than this age are removed at startup and daily after preview and confirmation. App migration backups containing deleted meetings are removed too; externally copied backups and exports remain.</p>
    {view?.retentionError&&<p role="alert" className="error">{view.retentionError}</p>}
    <label>Keep meetings for days (0 disables retention)<input type="number" min="0" max="3650" value={days} disabled={busy} onChange={event=>{setDays(Number(event.target.value));setView(previous=>previous&&({...previous,preview:undefined}))}}/></label>
    <div className="form-actions"><button disabled={busy||!Number.isInteger(days)||days<1||days>3650} onClick={()=>void run({action:'retention-preview',days})}>Preview retention</button><button disabled={busy||!Number.isInteger(days)||days<0||days>3650||days>0&&!view?.preview} onClick={()=>void run({action:'retention-save',days,token:view?.preview?.token})}>{days?'Enable confirmed retention':'Disable retention'}</button></div>
    {view?.preview&&<p role="status">{view.preview.count} completed meetings would be deleted. The confirmation expires after five minutes; preview again if meetings change.</p>}
    <h3>Reset this profile</h3><p>Removes managed meetings, notes, transcripts, settings, credentials, consent records and backups on next launch. Exported copies and externally downloaded models remain. This cannot be undone.</p>
    <label>Type DELETE ALL VINXA DATA<input type="text" autoComplete="off" value={confirmation} disabled={busy} onChange={event=>setConfirmation(event.target.value)}/></label>
    <button disabled={busy||confirmation!=='DELETE ALL VINXA DATA'} onClick={()=>void run({action:'reset',confirmation:'DELETE ALL VINXA DATA'})}>Review full profile reset</button>
  </section>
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
