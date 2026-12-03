import { useEffect, useRef, useState } from 'react'
import type { Phase2Snapshot } from '../../../shared/phase2'
import type { WorkspaceRequest, WorkspaceView } from '../../../shared/workspace'
import { LoadingIndicator } from './Loading'
type Destination='dashboard'|'transcription'|'ai'|'settings'|'tools'|'library'
const names=['Welcome and privacy','Microphone and mute','Microphone test','System-audio test','Speech readiness and storage','Shortcuts and notes provider']

export function OnboardingWizard({snapshot,onNavigate}:{snapshot:Phase2Snapshot;onNavigate(destination:Destination):void}){
  const [step,setStep]=useState(0),[privacy,setPrivacy]=useState(false),[muteNotice,setMuteNotice]=useState(false),[notes,setNotes]=useState(false)
  const [view,setView]=useState<WorkspaceView>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  const heard=useRef<{mic?:string;system?:string}>({}),[heardCurrent,setHeardCurrent]=useState(false)
  const real=snapshot.mode!=='demo'
  useEffect(()=>{let active=true;if(real)void window.vinxaPhase5.request({type:'workspace',request:{action:'inspect'}}).then(result=>{if(active)setView(result.workspace)}).catch(()=>{if(active)setError('Setup status could not be checked. Retry readiness checks.')});return()=>{active=false}},[real])
  useEffect(()=>{
    const source=step===2?'mic':step===3?'system':null
    if(!source||!snapshot.sessionId||snapshot.state!=='recording'||!real)return
    if((source==='mic'?snapshot.config.microphoneEnabled:snapshot.config.systemAudioEnabled)&&(snapshot.levels[source]??0)>.01){heard.current[source]=snapshot.sessionId;setHeardCurrent(true)}
  },[step,snapshot.revision,real])
  useEffect(()=>{setHeardCurrent(false);setError('');setMessage('')},[step])
  async function request(command:WorkspaceRequest){
    if(busy)return;setBusy(true);setError('');setMessage('')
    try{const result=await window.vinxaPhase5.request({type:'workspace',request:command});if(result.workspace)setView(result.workspace);setMessage(result.message)}catch(error){setError((error instanceof Error?error.message:'Setup check failed.').replace(/^Error invoking remote method '[^']+': Error: /,''))}finally{setBusy(false)}
  }
  async function startTest(){
    setHeardCurrent(false);setBusy(true);setError('')
    try{await window.vinxaPhase2.command({type:'start'})}catch{setError('Could not open the normal consent/setup flow. Finish the current session or check speech readiness.')}finally{setBusy(false)}
  }
  const source=step===2?'mic':'system'
  const tested=step===2?view?.readiness.micTestPassed:view?.readiness.systemTestPassed
  const canAdvance=step===0?privacy:step===1?muteNotice:step===2||step===3?tested:step===4?view?.readiness.speechReady&&(view?.readiness.freeBytes??0)>=256*1024*1024:true
  return <section className="panel" aria-labelledby="guided-setup"><h2 id="guided-setup">Guided setup checks</h2>
    <p>Step {step+1} of 6: <strong>{names[step]}</strong>. Saved source checks stay valid for 24 hours; actual recognition quality still needs review.</p>
    <progress max={6} value={step} aria-label="Guided setup progress"/>
    {!real&&<p className="notice">Demo mode cannot pass real device or model checks. Run a real recording profile to complete setup.</p>}
    {busy&&<LoadingIndicator label="Checking setup…"/>}{error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status" className="notice">{message}</p>}
    {(step===2||step===3)&&snapshot.notice&&<p role="status" className="notice">{snapshot.notice}</p>}
    {step===0&&<><p>Offline speech stays local. Online speech sends selected audio to Deepgram. Cloud notes send transcript content to their separately chosen provider. Inform participants before every recording; this wizard does not replace recording consent.</p><label className="check"><input type="checkbox" checked={privacy} onChange={event=>setPrivacy(event.target.checked)}/>I understand the selected mode and will obtain participant consent.</label></>}
    {step===1&&<><p>Meeting-app mute does not mute Vinxa. Use Vinxa Microphone mute, Pause or Stop. Headphones reduce remote-speaker echo. The next step checks actual microphone capture through the normal consent flow.</p><label className="check"><input type="checkbox" checked={muteNotice} onChange={event=>setMuteNotice(event.target.checked)}/>I understand Vinxa’s independent microphone controls.</label><button onClick={()=>onNavigate('settings')}>Review microphone and shortcuts</button></>}
    {(step===2||step===3)&&<>
      <p>{step===2?'Start a short microphone test, enable the microphone in setup, consent, and speak clearly.':'Start a short system-audio test, enable system/meeting audio in setup, consent, then play known speech through the selected output or meeting.'} Confirm a live meter, then Stop and verify the saved WAV. Test speech is saved as an ordinary meeting you can delete afterward.</p>
      <p>{tested?'Saved source test passed.':heardCurrent?'Live signal detected; Stop and verify the saved file.':'Waiting for real audio signal in this test.'}</p>
      <button disabled={!real||busy||snapshot.busy||['recording','paused','stopping','awaiting-consent'].includes(snapshot.state)} onClick={()=>void startTest()}>Start consented test recording</button>
      <button disabled={busy||snapshot.busy||!['recording','paused'].includes(snapshot.state)} onClick={()=>{void window.vinxaPhase2.command({type:'stop'}).catch(()=>setError('Stop failed. Inspect the session error and recover it in Library.'))}}>Stop test recording</button>
      <button disabled={!real||busy||snapshot.state!=='completed'||!snapshot.sessionId||heard.current[source]!==snapshot.sessionId} onClick={()=>snapshot.sessionId&&void request({action:'check-recording',id:snapshot.sessionId,source})}>Verify saved {source==='mic'?'microphone':'system'} WAV</button>
    </>}
    {step===4&&<><p>Speech engine: {view?.readiness.speechReady?'Ready':'Not verified'}. Free profile-drive space: {view?Math.floor(view.readiness.freeBytes/1024**2)+' MiB':'not checked'}. At least 256 MiB is required for this check; long meetings need more.</p><button disabled={!real||busy} onClick={()=>void request({action:'inspect'})}>Check speech and storage</button><button onClick={()=>onNavigate('transcription')}>Open Transcription settings</button></>}
    {step===5&&<>
      <p>Shortcut registration: {view?.readiness.shortcutsReady?'Passed':'Resolve missing/conflicting shortcuts in Settings'}. Notes provider: {view?.readiness.notesVerified?'Previously tested and saved':'Not verified'}.</p>
      <label className="check"><input type="checkbox" checked={notes} onChange={event=>setNotes(event.target.checked)}/>Enable automatic notes with my verified AI Provider. Leave off for transcription-only mode.</label>
      <div className="form-actions"><button onClick={()=>onNavigate('settings')}>Open Settings</button><button onClick={()=>onNavigate('ai')}>Open AI Provider</button><button disabled={!real||busy} onClick={()=>void request({action:'inspect'})}>Refresh readiness</button></div>
      <button className="primary" disabled={!real||busy||!privacy||!muteNotice||!view?.readiness.shortcutsReady||!view.readiness.speechReady||notes&&!view.readiness.notesVerified} onClick={()=>void request({action:'finish-onboarding',privacy:true,microphoneNotice:true,notes})}>Complete verified setup</button>
      {view?.readiness.onboardingComplete&&<p role="status">Setup completed. Each future recording still requires consent.</p>}
    </>}
    <div className="form-actions"><button disabled={busy||step===0} onClick={()=>setStep(step-1)}>Previous step</button>{step<5&&<button disabled={busy||!canAdvance} onClick={()=>setStep(step+1)}>Next step</button>}</div>
  </section>
}
