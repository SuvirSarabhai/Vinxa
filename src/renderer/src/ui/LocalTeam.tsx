import { useCallback, useEffect, useState } from 'react'
import type { LocalSuggestion, LocalTeamView, TeamCommand } from '../../../shared/local-team'

export function useLocalTeam() {
  const [view,setView]=useState<LocalTeamView|null>(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const refresh=useCallback(async()=>{
    try {setView(await window.vinxaLocalTeam.command({type:'view'}))} catch(error){setError(error instanceof Error?error.message:String(error))}
  },[])
  useEffect(()=>{if(window.location.hash)return;void refresh();const timer=setInterval(()=>void refresh(),2000);return()=>clearInterval(timer)},[refresh])
  const run=async(command:TeamCommand)=>{
    setBusy(true);setError('')
    try{setView(await window.vinxaLocalTeam.command(command));return true}
    catch(error){setError(error instanceof Error?error.message:String(error));return false}
    finally{setBusy(false)}
  }
  return {view,error,busy,run}
}
export type LocalTeamModel=ReturnType<typeof useLocalTeam>

function Assignment({model,suggestion}:{model:LocalTeamModel;suggestion?:LocalSuggestion}) {
  const [title,setTitle]=useState(suggestion?.title??'')
  const [owner,setOwner]=useState(()=>model.view?.users.find(user=>user.name.toLowerCase()===suggestion?.ownerName.toLowerCase())?.id??'')
  const [due,setDue]=useState(suggestion?.due??'')
  return <form className="panel" style={{padding:16,marginBottom:12}} onSubmit={async event=>{event.preventDefault();if(await model.run({type:'assign',title,owner,due,suggestion:suggestion?.id})){setTitle('');setDue('')}}}>
    <h3>{suggestion?'Review suggested action':'Assign a task'}</h3>
    {suggestion&&<p className="muted">{suggestion.meeting} · Spoken owner: {suggestion.ownerName||'Not specified'}{suggestion.quote&&<><br/><q>{suggestion.quote}</q></>}</p>}
    <div className="settings-field-grid">
      <label>Task<input required maxLength={300} value={title} onChange={event=>setTitle(event.target.value)}/></label>
      <label>Assign to<select required value={owner} onChange={event=>setOwner(event.target.value)}><option value="">Choose a local account</option>{model.view?.users.map(user=><option key={user.id} value={user.id}>{user.name} ({user.email})</option>)}</select></label>
      <label>Due (as stated)<input value={due} maxLength={200} placeholder="Not specified" onChange={event=>setDue(event.target.value)}/></label>
    </div>
    <p className="muted">Assigned by: {model.view?.user?.name}. Confirming creates a task and an in-app notification.</p>
    <button className="primary" disabled={model.busy||!owner||!title.trim()}>Confirm assignment</button>{suggestion&&<button type="button" disabled={model.busy} onClick={()=>void model.run({type:'dismiss',id:suggestion.id})}>Dismiss</button>}
  </form>
}

export function LocalTeam({model}:{model:LocalTeamModel}) {
  const {view,run,busy,error}=model
  const [signup,setSignup]=useState(false)
  const [name,setName]=useState(''),[email,setEmail]=useState(''),[password,setPassword]=useState('')
  const [sample,setSample]=useState('Navra will have to complete the integration by September.')
  const [meetings,setMeetings]=useState<{id:string;title:string}[]>([]),[meeting,setMeeting]=useState('')
  useEffect(()=>{if(view?.user?.role==='manager')void window.vinxaMeetings.list().then(result=>setMeetings(result.meetings)).catch(()=>setMeetings([]))},[view?.user?.id])
  if(!view)return <p role="status">{error||'Loading local team…'}</p>
  const manager=view.user?.role==='manager'
  const create=signup||view.firstAccount
  const userName=(id:string)=>view.users.find(user=>user.id===id)?.name??'Unknown account'
  return <section className="settings-page">
    <p className="notice">Local SQLite demo · One shared team on this Windows profile. Accounts protect task operations only; the recording library remains shared. No email or cross-device delivery.</p>
    {error&&<p role="alert" className="error">{error}</p>}
    {!view.user?<form className="panel" style={{padding:24}} onSubmit={async event=>{event.preventDefault();if(await run(create?{type:'signup',name,email,password}:{type:'signin',email,password}))setPassword('')}}>
      <h2>{create?'Create a local account':'Sign in'}</h2>
      <p>{view.firstAccount?'The first account is the manager. Create your own account first, then sign out and create Navra’s member account.':'Additional accounts join this PC’s demo team as members.'}</p>
      <div className="settings-field-grid">
      {create&&<label>Name<input required value={name} maxLength={300} autoComplete="name" onChange={event=>setName(event.target.value)}/></label>}
      <label>Email<input required type="email" value={email} autoComplete="username" onChange={event=>setEmail(event.target.value)}/></label>
      <label>Password<input required type="password" minLength={create?8:1} maxLength={128} autoComplete={create?'new-password':'current-password'} value={password} onChange={event=>setPassword(event.target.value)}/></label>
      </div><button className="primary" disabled={busy}>{create?'Sign up':'Sign in'}</button>{!view.firstAccount&&<button type="button" disabled={busy} onClick={()=>{setSignup(!signup);setPassword('')}}>{signup?'Use existing account':'Create account'}</button>}
    </form>:<>
      <div className="section-heading"><div><h2>{view.user.name}</h2><p>{view.user.email} · {view.user.role}</p></div><button disabled={busy} onClick={()=>void run({type:'signout'})}>Sign out / switch account</button></div>
      <details className="panel" style={{padding:16,marginBottom:16}}><summary>Local demo team ({view.users.length})</summary>{view.users.map(user=><p key={user.id}>{user.name} · {user.email} · {user.role}</p>)}</details>
      <h3>Notifications ({view.notices.filter(notice=>!notice.read).length} unread)</h3>
      {!view.notices.length&&<p className="muted">No notifications yet.</p>}
      {view.notices.map(notice=><p key={notice.id}>{notice.message} {!notice.read&&<button disabled={busy} onClick={()=>void run({type:'read',id:notice.id})}>Mark read</button>}</p>)}
      {manager&&<>
        <h2>Live suggestions ({view.suggestions.length})</h2>
        <p className="muted">Sign in before recording. Explicit English “Name will / needs to / has to / must …” phrases in finalized transcript lines appear here. This demo uses phrase rules, so review names, tasks and deadlines before confirming.</p>
        {view.suggestions.map(suggestion=><Assignment key={suggestion.id} model={model} suggestion={suggestion}/>)}
        <details className="panel" style={{padding:16,marginBottom:16}}><summary>Try without recording or import a saved meeting</summary>
          <label>Typed demo utterance<textarea value={sample} maxLength={2000} onChange={event=>setSample(event.target.value)}/></label><button disabled={busy||!sample.trim()} onClick={()=>void run({type:'sample',text:sample})}>Extract demo suggestion</button>
          <label>Saved meeting<select value={meeting} onChange={event=>setMeeting(event.target.value)}><option value="">Choose a meeting</option>{meetings.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label><button disabled={busy||!meeting} onClick={()=>void run({type:'import',meetingId:meeting})}>Import actions for review</button>
        </details>
        <Assignment model={model}/>
      </>}
      <h2>{manager?'Team assignments':'Assigned to me'}</h2>
      {!view.tasks.length&&<p>No tasks yet.</p>}
      {view.tasks.map(task=><article key={task.id} className="panel" style={{padding:16,marginBottom:12}}>
        <h3>{task.title}</h3><p>Assigned to {userName(task.owner)} · Assigned by {userName(task.assignedBy)} · Due: {task.due||'Not specified'}</p>
        {task.meeting&&<p className="muted">Meeting: {task.meeting}</p>}{task.quote&&<blockquote>{task.quote}</blockquote>}
        <label>Status<select aria-label={`Status: ${task.title}`} disabled={busy} value={task.status} onChange={event=>void run({type:'status',id:task.id,status:event.target.value as 'pending'|'in-progress'|'done'})}><option value="pending">To do</option><option value="in-progress">In progress</option><option value="done">Completed</option></select></label>
      </article>)}
    </>}
  </section>
}
