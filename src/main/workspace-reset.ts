import { lstat, readdir, rm, writeFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { inside } from './managed-files'
const marker='workspace-reset-request.json'
export async function requestProfileReset(root:string):Promise<void>{await writeFile(join(root,marker),JSON.stringify({requested:true}),{mode:0o600})}
/** Explicit allowlist: Chromium-owned locked files are cleared through Electron. */
export async function applyProfileReset(root:string):Promise<boolean>{
  try{if(JSON.parse(await readFile(join(root,marker),'utf8')).requested!==true)throw new Error('Invalid reset request.')}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error}
  const absolute=resolve(root),info=await lstat(absolute)
  if(info.isSymbolicLink())throw new Error('Linked profile reset refused.')
  for(const name of await readdir(absolute)){
    if(!['meetings','backups','logs'].includes(name)&&!name.startsWith('meetings.sqlite3')&&!['phase2-hotkeys.json','phase5-speech.json','speech-connection.json','consent-events.jsonl','phase5-encryption-request.json'].includes(name))continue
    const target=join(absolute,name)
    if(!inside(absolute,target)||target===absolute)throw new Error('Unsafe reset path.')
    if((await lstat(target)).isSymbolicLink())throw new Error('Linked data reset refused.')
    await rm(target,{recursive:true,force:true})
  }
  return true
}
export async function completeProfileReset(root:string):Promise<void>{await rm(join(root,marker),{force:true})}
