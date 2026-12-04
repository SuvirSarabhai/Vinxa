import {useEffect,useState} from 'react'
import {SettingStatus,useAppliedSetting} from './SettingStatus'
export function RecordingFolder(){
  const [path,setPath]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('')
  const refresh=async()=>{const value=await window.vinxaPhase5.request({type:'recording-folder',action:'get'});setPath(value.recordingFolder ?? '')}
  useEffect(()=>{void refresh().catch(()=>setError('Recording folder could not be loaded.'))},[])
  useAppliedSetting('recording-folder',refresh)
  async function run(action:'choose'|'open'){
    setBusy(true);setError('')
    try{const value=await window.vinxaPhase5.request({type:'recording-folder',action});setPath(value.recordingFolder ?? path);setMessage(value.message)}catch(error){setError(error instanceof Error?error.message:'Recording folder is unavailable.')}
    finally{setBusy(false)}
  }
  return <section className="panel notes-settings"><h2>Recording folder</h2><p>{path || 'Loading folder…'}</p>
    <p>New recordings are saved in meeting folders here. Folder changes apply to the next session. Existing recordings stay in their original location.</p>
    <SettingStatus quiet name="recording-folder"/><button disabled={busy} onClick={()=>void run('choose')}>Choose Folder</button>{' '}
    <button disabled={busy || !path} onClick={()=>void run('open')}>Open Folder</button>
    {message&&<p role="status">{message}</p>}{error&&<p className="error" role="alert">{error}</p>}</section>
}
