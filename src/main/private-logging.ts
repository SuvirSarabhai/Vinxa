import { appendFileSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Console arguments can contain speech or credentials: record shape, never values. */
export function installPrivateLogging(root:string):()=>void{
  const directory=join(root,'logs');mkdirSync(directory,{recursive:true})
  if(lstatSync(directory).isSymbolicLink())throw new Error('Linked log directory refused.')
  const file=join(directory,'app.log'),methods=['log','info','warn','error','debug'] as const
  const previous=new Map(methods.map(method=>[method,console[method]]))
  for(const method of methods)console[method]=(...args:unknown[])=>{
    const row=JSON.stringify({at:new Date().toISOString(),level:method,event:'application-console',argumentTypes:args.map(value=>value instanceof Error?'Error':typeof value)})+'\n'
    try{
      if(existsSync(file)){
        const info=lstatSync(file);if(info.isSymbolicLink()||info.nlink>1)return
        if(statSync(file).size+Buffer.byteLength(row)>1024*1024){
          rmSync(file+'.3',{force:true})
          for(let i=2;i>=1;i--)if(existsSync(file+'.'+i))renameSync(file+'.'+i,file+'.'+(i+1))
          renameSync(file,file+'.1')
        }
      }
      appendFileSync(file,row,{mode:0o600})
    }catch{/* Logging must not leak the original arguments or stop recording on disk failure. */}
    previous.get(method)?.call(console,`[Vinxa ${method}] Details redacted; use the visible app error and Copy diagnostics.`)
  }
  return()=>{for(const method of methods)console[method]=previous.get(method)!}
}
