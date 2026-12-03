import { useState } from 'react'
import { failureHelp } from '../../../shared/failures'
export function FailureNotice({message}:{message:string}){
  const help=failureHelp(message),[busy,setBusy]=useState(false),[result,setResult]=useState('')
  async function recover(){
    if(help.action){setBusy(true);try{const response=await window.vinxaPhase5.request({type:'workspace',request:{action:help.action}});setResult(response.message)}catch{setResult('Recovery did not complete. Open the related settings or Help and retry.')}finally{setBusy(false)}}
    window.dispatchEvent(new CustomEvent('vinxa:navigate',{detail:help.view}))
  }
  return <div className="error message failure-notice" role="alert"><div><strong>{help.title}</strong><p>{message.replace(/^Error invoking remote method '[^']+': Error: /,'')}</p><small>Reference: {help.id}</small>{result&&<p>{result}</p>}</div><button disabled={busy} onClick={()=>void recover()}>{busy?'Working…':help.recovery}</button></div>
}
