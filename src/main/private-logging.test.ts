import { expect,it } from 'vitest'
import { mkdtempSync,readFileSync,rmSync,existsSync,writeFileSync,mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installPrivateLogging } from './private-logging'
it('never persists console speech/secret arguments and rotates bounded files',()=>{
  const root=mkdtempSync(join(tmpdir(),'vinxa-private-logs-'));mkdirSync(join(root,'logs'));writeFileSync(join(root,'logs','app.log'),'0'.repeat(1024*1024))
  const restore=installPrivateLogging(root)
  try{
    console.warn('TRANSCRIPT_CANARY',{apiKey:'SECRET_CANARY'},new Error('ERROR_CONTAINING_SPEECH_CANARY'))
    const log=readFileSync(join(root,'logs','app.log'),'utf8')
    expect(log).toContain('application-console');expect(log).not.toMatch(/TRANSCRIPT_CANARY|SECRET_CANARY|ERROR_CONTAINING_SPEECH_CANARY/)
    expect(existsSync(join(root,'logs','app.log.1'))).toBe(true)
  }finally{restore();rmSync(root,{recursive:true,force:true})}
})
