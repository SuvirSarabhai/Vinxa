import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'

/** Called only after validating that the path belongs to the requested meeting. */
export async function audioResponse(path:string, request:Request):Promise<Response> {
  const size=(await stat(path)).size
  const headers=new Headers({'Content-Type':'audio/wav','Accept-Ranges':'bytes','Content-Length':String(size)})
  const range=request.headers.get('range')
  let start=0,end=size-1
  if (range) {
    const match=/^bytes=(\d*)-(\d*)$/.exec(range)
    if (!match || !match[1] && !match[2]) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}})
    start=match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]))
    end=match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start>end || start>=size) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}})
    headers.set('Content-Range',`bytes ${start}-${end}/${size}`)
    headers.set('Content-Length',String(end-start+1))
  }
  if (!size) return new Response(null,{headers})
  const stream=createReadStream(path,{start,end,signal:request.signal})
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>,{status:range ? 206 : 200,headers})
}
