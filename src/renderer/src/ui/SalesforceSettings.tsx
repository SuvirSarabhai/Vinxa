import { useEffect, useState, type ReactNode } from 'react'
import { salesforceConfigSchema, salesforceRecordId, type SalesforceConfig } from '../../../shared/salesforce'
import type { Phase5Request, Phase5Result } from '../../../shared/phase5'
import { LoadingIndicator } from './Loading'
import { ToolHeading, useToolMeeting } from './ToolsShared'
import { Icon } from './Icon'

export function salesforceDeliveries(rows:Phase5Result['crm']) {
  return (rows??[]).filter(row=>{try{const url=new URL(row.endpoint);return url.protocol==='https:'&&/^[a-z0-9][a-z0-9.-]*\.my\.salesforce\.com$/i.test(url.hostname)&&url.pathname.startsWith('/services/data/')}catch{return false}})
}

export function SalesforceSettings({meetingId,meetingPicker}:{meetingId:string;meetingPicker?:ReactNode}){
  const [config,setConfig]=useState<SalesforceConfig>({origin:'',apiVersion:'v61.0',objectName:'Vinxa_Meeting__c',externalIdField:'Vinxa_Key__c',parentField:'Account__c',contentField:'Notes__c'})
  const [view,setView]=useState<Phase5Result['salesforce']>(),[recordId,setRecordId]=useState(''),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  const delivery=useToolMeeting(meetingId)
  useEffect(()=>{let active=true;void window.vinxaPhase5.request({type:'salesforce-status'}).then(result=>{if(active){setView(result.salesforce);if(result.salesforce?.config)setConfig(result.salesforce.config)}}).catch(()=>{if(active)setError('Salesforce status could not be loaded.')});return()=>{active=false}},[])
  useEffect(()=>{setConsent(false)},[meetingId])
  async function run(request:Phase5Request){
    if(busy)return;setBusy(true);setError('');setMessage('')
    try{const result=await window.vinxaPhase5.request(request);if(result.salesforce)setView(result.salesforce);setMessage(result.message);if(request.type==='salesforce-send')await delivery.refresh()}catch(error){setError((error instanceof Error?error.message:'Salesforce operation failed.').replace(/^Error invoking remote method '[^']+': Error: /,''));if(request.type==='salesforce-send')await delivery.refresh()}finally{setBusy(false)}
  }
  const history=salesforceDeliveries(delivery.detail?.crm)
  return <section className="panel tool-card salesforce-tool" aria-label="Salesforce CRM">
    <ToolHeading icon="layers" title="Salesforce CRM" description="Send reviewed meeting decisions and actions to your organization's Salesforce instance."/>
    <p className="tool-connection-status"><Icon name="shield"/>Opt-in external delivery<span>{!view?'Loading connection status…':view.configured?'Configuration saved':'Not connected'}</span></p>
    <div className="tool-security-note"><Icon name="shield"/><p>The secure Windows dialog masks your token. Verified credentials are encrypted with Windows secure storage on this device. Reconnect if your token expires.</p></div>
    {busy&&<LoadingIndicator label="Working with Salesforce…"/>}{error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status" className="notice">{message}</p>}
    <fieldset disabled={busy}><legend className="sr-only">Salesforce connection and delivery</legend>
      <div className="salesforce-config-grid">
      <label>Salesforce API instance<input required type="url" placeholder="https://your-org.my.salesforce.com" value={config.origin} onChange={event=>{setConfig({...config,origin:event.target.value});setConsent(false)}}/></label>
      <label>Salesforce API version<input required value={config.apiVersion} onChange={event=>{setConfig({...config,apiVersion:event.target.value});setConsent(false)}}/></label>
      {([['objectName','Object API name'],['externalIdField','Unique external ID field'],['parentField','Parent record lookup field'],['contentField','Decisions/actions text field']] as const).map(([key,label])=><label key={key}>{label}<input required value={config[key]} onChange={event=>{setConfig({...config,[key]:event.target.value});setConsent(false)}}/></label>)}
      </div>
      <details className="tool-mapping-help"><summary>Field mapping requirements</summary><p>All fields are required. Use a writable object, a unique Text External ID (at least 64 characters), a parent-record lookup and a text/long-text field. These example API names must be created or mapped by your Salesforce administrator. API permissions and token renewal are managed by your organization.</p></details>
      <div className="tool-actions connection-actions"><button className="primary" disabled={!view||!salesforceConfigSchema.safeParse(config).success} onClick={()=>void run({type:'salesforce-configure',value:config})}>Enter token securely and verify mapping</button><button disabled={!view?.configured} onClick={()=>void run({type:'salesforce-disconnect'})}>Disconnect Salesforce</button></div>
      <p className="tool-help">{view?.configured?'Configuration was verified when saved. Delivery checks permissions again; token availability can change.':'Connect explicitly to verify the field mapping. No meeting content is sent during configuration.'}</p>
      <section className="salesforce-delivery" aria-label="Salesforce delivery"><h3>Send reviewed meeting insights</h3><p className="tool-help">Choose a meeting and destination record. You will review a confirmation before sending.</p>
      {meetingPicker}
      <label>Salesforce parent record ID<input required value={recordId} maxLength={18} placeholder="15 or 18 character record ID" onChange={event=>{setRecordId(event.target.value);setConsent(false)}}/></label>
      <label className="check"><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)}/>I reviewed this meeting’s decisions/actions and allow them and its title to be sent to the configured Salesforce instance. Audio and transcript are excluded.</label>
      <button className="primary" disabled={!view?.configured||JSON.stringify(view.config)!==JSON.stringify(config)||!meetingId||!consent||!salesforceRecordId.safeParse(recordId).success} onClick={()=>void run({type:'salesforce-send',id:meetingId,recordId})}>Review and send to Salesforce</button></section>
    </fieldset>
    <section className="salesforce-history" aria-label="Salesforce delivery history"><h3>Delivery history</h3><p className="tool-help">Latest attempt for each record and destination. Repeated sends update the same linked record; changing saved notes marks prior deliveries stale.</p>
      {delivery.loading?<LoadingIndicator label="Loading delivery history…"/>:delivery.error?<p className="error" role="alert">{delivery.error}</p>:!meetingId?<p className="tool-help">Choose a meeting to see its deliveries.</p>:!history.length?<p className="tool-help">No Salesforce deliveries for this meeting.</p>:<ul>{history.map(row=><li key={row.endpoint+row.recordId}><strong>{row.recordId}</strong><span>{row.status}{row.sentAt?' · '+new Date(row.sentAt).toLocaleString():''}</span><small>{row.endpoint}</small></li>)}</ul>}
    </section>
  </section>
}
