import { stat, realpath, open, unlink, mkdir, link, readFile, writeFile } from 'node:fs/promises'
import { join, dirname, extname, win32 } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { MeetingAudioSpool } from './audio/spool'
import type { MeetingStore } from './db/repository'
import type { RecordingConfig } from '../shared/contracts'
import { getSettingsManager, preparedSetting } from './settings-manager'

export function recordingName(input:string):string {
  let name=input.replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').trim().replace(/[. ]+$/g,'') || 'Meeting'
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) name='_'+name
  return name.slice(0,100).replace(/[. ]+$/g,'') || 'Meeting'
}
export async function validateRecordingFolder(input:string):Promise<string> {
  if (!input || input.includes('\0') || !win32.isAbsolute(input)) throw new Error('Choose an absolute recording folder.')
  const path=await realpath(input)
  if (/(?:^|[\\/])(?:Windows|Program Files(?: \(x86\))?)(?:[\\/]|$)/i.test(path)) throw new Error('Choose a folder outside Windows and Program Files.')
  if (!(await stat(path)).isDirectory()) throw new Error('The recording location must be a directory.')
  if (join(path,'meetings','0'.repeat(36),'Meeting_remote.wav').length>=260) throw new Error('Choose a shorter folder path so recording paths stay under 260 characters.')
  const probe=join(path,'.vinxa-write-test-'+randomUUID())
  const handle=await open(probe,'wx')
  try {await handle.writeFile('Vinxa write test')} finally {await handle.close();await unlink(probe)}
  return path
}
export async function recordingDriveWarning(path:string):Promise<string> {
  if(path.startsWith('\\\\'))return 'This is a network or UNC folder. Disconnection can interrupt saving audio.'
  const drive=/^([a-z]):/i.exec(path)?.[1]
  if (!drive || process.platform!=='win32')return ''
  try {
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}:'").DriveType`],{windowsHide:true,timeout:5000})
    return stdout.trim()==='2'?'This is a removable drive. Keep it connected until recording finishes.':stdout.trim()==='4'?'This is a network drive. Disconnection can interrupt saving audio.':''
  }catch{return 'The drive type could not be checked. Keep the recording folder available until recording finishes.'}
}
export class RecordingStorage {
  warning=''
  constructor(readonly store:MeetingStore,private readonly changed:()=>void){
    const manager=getSettingsManager()
    manager?.register('recording-folder',{schema:z.string().min(1).max(220),mode:'next-boundary',boundary:'session',owners:['RecordingStorage','MeetingAudioSpool'],
      read:()=>this.root,prepare:async path=>{await validateRecordingFolder(path);return preparedSetting(()=>{})},persist:path=>{store.setSetting('recording-folder',path);changed()}})
  }
  get root():string{return this.store.setting('recording-folder') || this.store.userData}
  async choose(window:Electron.BrowserWindow):Promise<string>{
    const {dialog}=await import('electron')
    const selected=await dialog.showOpenDialog(window,{title:'Choose recording folder',defaultPath:this.root,properties:['openDirectory']})
    if(selected.canceled || !selected.filePaths[0])return 'Folder selection cancelled.'
    const path=await validateRecordingFolder(selected.filePaths[0]), warning=await recordingDriveWarning(path)
    if(warning && (await dialog.showMessageBox(window,{type:'warning',title:'Recording folder',message:warning,buttons:['Cancel','Use folder'],defaultId:0,cancelId:0,noLink:true})).response!==1)return 'Folder selection cancelled.'
    const manager=getSettingsManager();if(!manager)throw new Error('Settings Manager is unavailable.')
    await manager.change('recording-folder',path)
    return manager.snapshot().states['recording-folder'].message
  }
  async open(window:Electron.BrowserWindow):Promise<string>{
    const {dialog,shell}=await import('electron'),path=this.root
    try {if(!(await stat(path)).isDirectory())throw new Error('Not a directory')}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new Error('The saved recording folder is unavailable. Choose another folder.')
      const answer=await dialog.showMessageBox(window,{type:'question',title:'Recording folder missing',message:'The saved recording folder is missing.',detail:path,buttons:['Cancel','Recreate folder','Choose another'],defaultId:0,cancelId:0,noLink:true})
      if(answer.response===2)return this.choose(window)
      if(answer.response!==1)return 'Open folder cancelled.'
      await mkdir(path,{recursive:true});await validateRecordingFolder(path)
    }
    const error=await shell.openPath(path)
    if(error)throw new Error('The saved recording folder could not be opened: '+error)
    return 'Opened recording folder.'
  }
  async spool(_userData:string,id:string,config:RecordingConfig){
    const root=await validateRecordingFolder(this.root)
    const original=await MeetingAudioSpool.create(root,id,config),paths={...original.paths}
    const warn=(error:unknown)=>{this.warning='Audio could not be saved. '+(error instanceof Error?error.message:'Check disk space and folder permissions.')+' Recording continues; partial files are retained.';this.changed()}
    return {get paths(){return paths},append:async(...args:Parameters<typeof original.append>)=>{try{await original.append(...args)}catch(error){warn(error);throw error}},endSource:original.endSource.bind(original),finalize:async()=>{
      await original.finalize()
      for(const [key,suffix] of [['microphoneAudioPath','local'],['systemAudioPath','remote']] as const){
        const previous=paths[key];if(!previous)continue
        const directory=dirname(previous),extension=extname(previous)
        const budget=259-directory.length-extension.length-suffix.length-2-8
        const base=recordingName(config.title || new Date().toISOString().slice(0,16).replace(/[:T]/g,'-')).slice(0,Math.max(1,budget))
        for(let counter=0;counter<10000;counter++){
          const target=join(directory,base+'_'+suffix+(counter?'_'+counter:'')+extension)
          try {await link(previous,target)}catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')continue;warn(error);throw error}
          try {await unlink(previous)}catch(error){await unlink(target).catch(()=>{});throw error}
          paths[key]=target;this.store.audio(id,paths);break
        }
      }
      const metadataPath=join(original.directory,'metadata.json'),metadata=JSON.parse(await readFile(metadataPath,'utf8'))
      if(metadata.sources.mic && paths.microphoneAudioPath)metadata.sources.mic.file=win32.basename(paths.microphoneAudioPath)
      if(metadata.sources.system && paths.systemAudioPath)metadata.sources.system.file=win32.basename(paths.systemAudioPath)
      await writeFile(metadataPath,JSON.stringify(metadata,null,2))
      return paths
    }}
  }
}
