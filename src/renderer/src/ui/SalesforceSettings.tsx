import { useEffect, useState } from 'react'
import { salesforceConfigSchema, salesforceRecordId, type SalesforceConfig } from '../../../shared/salesforce'
import type { Phase5Request, Phase5Result } from '../../../shared/phase5'
import { LoadingIndicator } from './Loading'

export function SalesforceSettings({meetingId}:{meetingId:string}){
  const [config,setConfig]=useState<SalesforceConfig>({origin:'',apiVersion:'v61.0',objectName:'Vinxa_Meeting__c',externalIdField:'Vinxa_Key__c',parentField:'Account__c',contentField:'Notes__c'})
  const [view,setView]=useState<Phase5Result['salesforce']>(),[recordId,setRecordId]=useState(''),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  useEffect(()=>{let active=true;void window.vinxaPhase5.request({type:'salesforce-status'}).then(result=>{if(active){setView(result.salesforce);if(result.salesforce?.config)setConfig(result.salesforce.config)}}).catch(()=>{if(active)setError('Salesforce status could not be loaded.')});return()=>{active=false}},[])
  useEffect(()=>{setConsent(false)},[meetingId])
  async function run(request:Phase5Request){
    if(busy)return;setBusy(true);setError('');setMessage('')
    try{const result=await window.vinxaPhase5.request(request);if(result.salesforce)setView(result.salesforce);setMessage(result.message)}catch(error){setError((error instanceof Error?error.message:'Salesforce operation failed.').replace(/^Error invoking remote method '[^']+': Error: /,''))}finally{setBusy(false)}
  }
  return <section className="panel" aria-labelledby="salesforce-heading"><h2 id="salesforce-heading">Salesforce CRM</h2>
    <p>Opt-in external delivery. Configure a writable object with a unique Text External ID (at least 64 characters), a parent-record lookup and a text/long-text field. The example names below require your Salesforce administrator to create or map them; they are not built-in Salesforce fields.</p>
    <p>Use your API-enabled Salesforce instance and access token. The secure Windows key dialog masks the token. API permissions and access-token renewal are managed by your Salesforce org; an expired token requires reconnecting.</p>
    {busy&&<LoadingIndicator label="Working with Salesforce…"/>}{error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status" className="notice">{message}</p>}
    <fieldset disabled={busy}>
      <label>Salesforce API instance<input type="url" placeholder="https://your-org.my.salesforce.com" value={config.origin} onChange={event=>setConfig({...config,origin:event.target.value})}/></label>
      <label>Salesforce API version<input value={config.apiVersion} onChange={event=>setConfig({...config,apiVersion:event.target.value})}/></label>
      {([['objectName','Object API name'],['externalIdField','Unique external ID field'],['parentField','Parent record lookup field'],['contentField','Decisions/actions text field']] as const).map(([key,label])=><label key={key}>{label}<input value={config[key]} onChange={event=>setConfig({...config,[key]:event.target.value})}/></label>)}
      <div className="form-actions"><button disabled={!salesforceConfigSchema.safeParse(config).success} onClick={()=>void run({type:'salesforce-configure',value:config})}>Enter token securely and verify mapping</button><button disabled={!view?.configured} onClick={()=>void run({type:'salesforce-disconnect'})}>Disconnect Salesforce</button></div>
      <p>{view?.configured?'Configuration was verified when saved. Delivery checks permissions again; token availability can change.':'Salesforce is not connected. The local mock connector remains available.'}</p>
      <label>Salesforce parent record ID<input value={recordId} maxLength={18} placeholder="15 or 18 character record ID" onChange={event=>setRecordId(event.target.value)}/></label>
      <label className="check"><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)}/>I reviewed this meeting’s decisions/actions and allow them and its title to be sent to the configured Salesforce instance. Audio and transcript are excluded.</label>
      <button disabled={!view?.configured||JSON.stringify(view.config)!==JSON.stringify(config)||!meetingId||!consent||!salesforceRecordId.safeParse(recordId).success} onClick={()=>void run({type:'salesforce-send',id:meetingId,recordId})}>Review and send to Salesforce</button>
    </fieldset>
    <p className="field-help">Upsert uses a stable meeting-and-parent external ID. Repeated sends update the same linked record rather than intentionally creating duplicates. Check delivery status in the session tools; changing generated notes marks earlier deliveries stale.</p>
  </section>
}
