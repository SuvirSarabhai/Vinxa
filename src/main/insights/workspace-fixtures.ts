import type { TranscriptSegment } from '../../shared/contracts'

const line=(id:string,text:string,startMs:number,endMs:number):TranscriptSegment => ({id,meetingId:'fixture',source:'mic',speakerId:'you',text,startMs,endMs,isFinal:true})
export const workspaceFixtures = {
  short: [line('intro','The API budget is 240 rupees. We compared PostgreSQL 17 and MySQL because query plans are unstable.',0,60000),
    line('decision','We agreed to use PostgreSQL 17. Navya will deliver the concrete migration plan by Friday.',60000,180000)],
  noDecisions:[line('proposal','Maybe we could consider a cache. The latency concern is unresolved and needs measurements.',0,180000)],
  hinglish:[line('hinglish','PostgreSQL 17 ka latency 240 ms hai. Hum cache consider kar sakte hain. अभी निर्णय नहीं हुआ है।',0,180000)],
  long:Array.from({length:66},(_,i)=>line('topic-'+i,
    'Topic '+i+' has a specific API compatibility concern and a PostgreSQL 17 measurement of '+(240+i)+' ms. The alternative cache needs review because schema dependencies remain unresolved. '+
    (i===65?'We agreed to use PostgreSQL 17. Navya will deliver the concrete migration plan by Friday.':''),i*60000,i*60000+30000))
}
export function timestampReview(text:string):string[] { return text.match(/\b\d{1,2}:\d{2}\b/g) ?? [] }
