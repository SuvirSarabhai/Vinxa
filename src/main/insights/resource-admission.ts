import { cpus, freemem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

function usage() {
  return cpus().reduce((sum,cpu)=>({idle:sum.idle+cpu.times.idle,total:sum.total+Object.values(cpu.times).reduce((a,b)=>a+b,0)}),{idle:0,total:0})
}
/** A short admission sample, never a model benchmark or a busy-wait loop. */
export async function localResourceAdmission(signal:AbortSignal):Promise<string|null> {
  signal.throwIfAborted()
  if(freemem()<1024*1024*1024)return 'Local notes are waiting for at least 1 GiB of free RAM. Close other heavy applications, then retry.'
  const first=usage();await delay(300,undefined,{signal});const second=usage()
  const total=second.total-first.total
  if(total>0&&1-(second.idle-first.idle)/total>.9)return 'Local notes are waiting because CPU usage is above 90%. Close competing work, then retry.'
  return null
}
