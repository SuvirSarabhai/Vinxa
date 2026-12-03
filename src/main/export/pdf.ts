import { BrowserWindow } from 'electron'
import template from './template.html?raw'
import { meetingDetailSchema } from '../../shared/meetings'
import type { MeetingDetail } from '../../shared/meetings'
import { elapsed } from './markdown'
import { transcriptSpeaker } from '../../shared/speaker-label'
import { actionSentence, discussionNotes, recordText } from '../../shared/notes-format'
export function escapeHtml(text:string):string {return text.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))}
export function meetingHtml(input:MeetingDetail):string {
 const d=meetingDetailSchema.parse(input),m=d.meeting,e=escapeHtml
 const clean=(value:string)=>e(recordText(value,Object.values(d.speakers)))
 const notes=d.intelligence?.origins.notes==='edited' ? d.insights?.notes ?? [] : discussionNotes(d.insights?.notes ?? [],d.insights?.decisions.map(item=>item.text) ?? [],d.actions,Object.values(d.speakers))
 const content='<h1>'+e(m.title)+'</h1><p>Start: '+e(new Date(m.startedAt).toISOString())+
 '</p><p>End: '+(m.endedAt===null?'Not available':e(new Date(m.endedAt).toISOString()))+'</p><p>Duration: '+elapsed(m.duration)+
 '</p><p>Recording: '+m.recordingStatus+' · Notes: '+m.notesStatus+'</p>'+
 (m.error?'<p>Warning: '+e(m.error)+'</p>':'')+
 '<section><h2>Summary</h2><p>'+e(d.insights?.summary??'Notes are not available.')+'</p></section>'+
 '<section><h2>Notes</h2>'+(notes.map(note=>'<h3>'+clean(note.title)+'</h3><ul>'+note.bullets.map(b=>'<li>'+clean(b.text)+'</li>').join('')+'</ul>').join('')||'<p>No separate discussion points were recorded.</p>')+'</section>'+
 '<section><h2>Decisions</h2>'+(d.insights?.decisions.length ? '<ul>'+d.insights.decisions.map(x=>'<li>'+clean(x.text)+'</li>').join('')+'</ul>' : '<p>No confirmed decisions were recorded.</p>')+'</section>'+
 '<section><h2>Actions</h2>'+(d.actions.length ? '<ul>'+d.actions.map(x=>'<li>['+(x.status==='done'?'x':' ')+'] '+e(actionSentence({...x,task:recordText(x.task,Object.values(d.speakers))}))+'</li>').join('')+'</ul>' : '<p>No action items were recorded.</p>')+'</section>'+
 (d.bookmarks?.length?'<section><h2>Bookmarks</h2><ul>'+d.bookmarks.map(b=>'<li>['+elapsed(b.atMs)+'] '+e(b.note)+'</li>').join('')+'</ul></section>':'')+
 '<section class="transcript"><h2>Transcript</h2>'+([...d.transcript].sort((a,b)=>a.startMs-b.startMs||a.endMs-b.endMs||a.id.localeCompare(b.id)).map(s=>'<p><time>['+elapsed(s.startMs)+']</time> <strong>'+e(transcriptSpeaker(s,d.speakers))+':</strong> '+e(s.text)+'</p>').join('')||'<p>No finalized transcript.</p>')+'</section>'
 return template.replace('{{CONTENT}}',content)
}
export async function meetingPdf(detail:MeetingDetail):Promise<Buffer> {
 const window=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false}})
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 try {
   await window.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(meetingHtml(detail)))
   return await window.webContents.printToPDF({printBackground:true,pageSize:'A4',margins:{top:0.6,bottom:0.6,left:0.6,right:0.6}})
 } finally {window.destroy()}
}
