const {readFileSync}=require('node:fs')
const path=process.argv[2]
if(!path){console.error('Usage: node scripts/report-soak.cjs <profile/logs/soak-ID.jsonl>');process.exitCode=1;return}
let rows
try{rows=readFileSync(path,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line))}catch{console.error('Soak file is incomplete or invalid; preserve it and finish a new run.');process.exitCode=1;return}
const header=rows.find(row=>row.type==='header'),end=rows.find(row=>row.type==='end'),samples=rows.filter(row=>row.type==='sample')
if(!header||!end||!samples.length){console.error('Incomplete soak: header, samples and finalization are required.');process.exitCode=1;return}
const first=samples[0],last=samples.at(-1),recording=samples.filter(row=>row.recording==='recording'),issues=[]
if(end.truncated||end.elapsedMs<header.minutes*60000)issues.push('Duration incomplete or telemetry truncated')
if(samples.length*header.intervalMs<header.minutes*60000*.95)issues.push('Telemetry sample coverage is incomplete; sleep or event-loop stalls may have interrupted the run')
if(recording.length<samples.length*.9)issues.push('Less than 90% of samples show active recording')
if(recording.some(row=>!row.engineReady))issues.push('Speech readiness was lost during recording')
const keys=Object.keys(last.counters??{}),gaps={}
for(const key of keys)if(/drop|gap/.test(key)&&key.endsWith('.samples'))gaps[key]=(last.counters[key]??0)-(first.counters?.[key]??0)
if(Object.values(gaps).some(value=>value>16000))issues.push('Cumulative missing/dropped samples exceeded one second for a measured stage; inspect diagnostics')
if(!keys.length)issues.push('No numeric audio counters were collected')
const growthMiB=(last.rssBytes-first.rssBytes)/1024**2
if(growthMiB>128)issues.push('Main-process RSS grew more than 128 MiB; investigate growth across the run')
console.log(JSON.stringify({status:issues.length?'REVIEW REQUIRED':'NUMERIC CHECKS PASSED',minutes:header.minutes,samples:samples.length,mainRssGrowthMiB:Math.round(growthMiB),gapCounters:gaps,issues,acceptance:'Physical audio correctness, Python memory, every single-gap duration, word accuracy and speaker quality still require their separate checks.'},null,2))
if(issues.length)process.exitCode=1
