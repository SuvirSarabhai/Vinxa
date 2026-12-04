import { ipcMain, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { localTeamChannel, localTeamCommand } from '../shared/local-team'
import { LocalTeamStore, extractLocalActions } from './local-team-store'
import type { SessionController } from './session-controller'
import type { MeetingStore } from './db/repository'

export function installLocalTeam(window:BrowserWindow,root:string,controller:SessionController,meetings?:MeetingStore):()=>void {
  const store=new LocalTeamStore(join(root,'local-team-demo.sqlite3'))
  const seen=new Set<string>()
  let recordingId:string|null=null, reviewer:string|null=null, disposed=false
  let tail:Promise<unknown>=Promise.resolve()
  const unsubscribe=controller.subscribe(()=>{
    const snapshot=controller.snapshot()
    if(snapshot.sessionId!==recordingId){recordingId=snapshot.sessionId;reviewer=store.user()?.role==='manager'?store.userId:null;seen.clear()}
    if(!recordingId||!reviewer)return
    for(const segment of snapshot.segments){
      if(!segment.isFinal||seen.has(segment.id))continue
      seen.add(segment.id)
      try { extractLocalActions(segment.text).forEach((value,index)=>store.suggest(`${recordingId}:${segment.id}:${index}`,snapshot.config.title,value,reviewer)) }
      catch { console.error('Local demo action storage failed; recording continues.') }
    }
  })
  ipcMain.handle(localTeamChannel,(event,input:unknown)=>{
    if(event.senderFrame!==window.webContents.mainFrame)throw new Error('Untrusted local team sender.')
    const command=localTeamCommand.parse(input)
    const operation=tail.catch(()=>undefined).then(async()=>{
      if(disposed)throw new Error('Local team is closing.')
      if(['signup','signin','signout'].includes(command.type)&&['recording','paused','stopping','processing'].includes(controller.getState()))throw new Error('Stop recording before switching local accounts.')
      switch(command.type){
        case 'signup':await store.signup(command.name,command.email,command.password);break
        case 'signin':await store.signin(command.email,command.password);break
        case 'signout':store.userId=null;break
        case 'assign':store.assign(command.title,command.owner,command.due,command.suggestion);break
        case 'status':store.status(command.id,command.status);break
        case 'read':if(!store.userId)throw new Error('Sign in first.');store.db.prepare('UPDATE notices SET read=1 WHERE id=? AND recipient=?').run(command.id,store.userId);break
        case 'dismiss':store.requireManager();store.db.prepare('UPDATE suggestions SET resolved=1 WHERE id=? AND reviewer=?').run(command.id,store.userId);break
        case 'sample':store.requireManager();extractLocalActions(command.text).forEach((value,index)=>store.suggest(`sample:${randomUUID()}:${index}`,'Typed demo sample',value));break
        case 'import':{
          store.requireManager();if(!meetings)throw new Error('Saved meetings are unavailable in text-only Demo mode.')
          const detail=meetings.get(command.meetingId)
          for(const action of detail.actions)store.suggest(`saved:${command.meetingId}:${action.id}`,detail.meeting.title,{title:action.task,ownerName:action.owner??'',due:action.due??'',quote:''})
          if(!detail.actions.length)for(const segment of detail.transcript)extractLocalActions(segment.text).forEach((value,index)=>store.suggest(`saved-transcript:${command.meetingId}:${segment.id}:${index}`,detail.meeting.title,value))
          break
        }
      }
      return store.view()
    })
    tail=operation
    return operation
  })
  return ()=>{disposed=true;unsubscribe();ipcMain.removeHandler(localTeamChannel);void tail.catch(()=>undefined).finally(()=>store.close())}
}
