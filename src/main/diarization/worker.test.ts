import { expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DiarizationWorker, diarizationRuntime, type Runtime } from './worker'

it('selects the self-contained packaged worker and model',()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-bundled-speakers-'))
  try{
    const bundled=join(folder,'diarization');mkdirSync(bundled)
    const command=join(bundled,process.platform==='win32'?'vinxa-diarization.exe':'vinxa-diarization')
    for(const path of [command,join(bundled,'speaker.onnx'),join(bundled,'vad.onnx')])writeFileSync(path,'fixture')
    const runtime=diarizationRuntime(join(folder,'absent-source'),folder)
    expect(runtime.command).toBe(command)
    expect(runtime.args).toEqual([])
    expect(runtime.env.VINXA_LIVE_DIARIZATION_MODEL).toBe(join(bundled,'speaker.onnx'))
    expect(runtime.env.VINXA_LIVE_DIARIZATION_VAD).toBe(join(bundled,'vad.onnx'))
  }finally{rmSync(folder,{recursive:true,force:true})}
})

const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(predicate:()=>boolean){const end=Date.now()+6000;while(!predicate()&&Date.now()<end)await sleep(20);expect(predicate()).toBe(true)}
it('keeps an offline refinement window queued during worker startup',async()=>{
  const runtime:Runtime={command:process.execPath,args:['-e',`setTimeout(()=>{
    console.log(JSON.stringify({type:'ready'}));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const request=JSON.parse(line);
      console.log(JSON.stringify({type:'evidence',requestId:request.requestId,speechMs:0,spans:[],embedding:null,inferenceMs:1}));
    });
  },150);`],cwd:process.cwd(),env:process.env}
  let results=0
  const worker=new DiarizationWorker(()=>runtime,()=>{results++},()=>{},Number.POSITIVE_INFINITY)
  try{
    worker.offer({source:'system',startSample:0,pcm:Buffer.alloc(3200),queuedAt:performance.now()-5000})
    await until(()=>results===1)
    expect(worker.metrics.droppedWindows).toBe(0)
  }finally{await worker.close()}
})
it('bounds backlog when inference stalls and discards only diarization copies',async()=>{
  const runtime:Runtime={command:process.execPath,args:['-e',"console.log(JSON.stringify({type:'ready'}));process.stdin.resume();setInterval(()=>{},1000)"],cwd:process.cwd(),env:process.env}
  let ready=false
  const worker=new DiarizationWorker(()=>runtime,()=>{},message=>{if(message.includes('active'))ready=true})
  try{
    await until(()=>ready)
    for(let i=0;i<100;i++)worker.offer({source:'system',startSample:i*32000,pcm:Buffer.alloc(64000),queuedAt:performance.now()})
    expect(worker.metrics.maxQueue).toBe(2)
    expect(worker.metrics.droppedWindows).toBe(97)
  }finally{await worker.close()}
})

it('restarts an exited worker without accepting old evidence or growing the queue',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-worker-')),script=join(folder,'fake.cjs'),flag=join(folder,'started')
  writeFileSync(script,`const fs=require('node:fs');const first=!fs.existsSync(process.argv[2]);fs.writeFileSync(process.argv[2],'1');
console.log(JSON.stringify({type:'ready'}));require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 if(first)process.exit(1);const r=JSON.parse(line);console.log(JSON.stringify({type:'evidence',requestId:r.requestId,speechMs:0,spans:[],embedding:null,inferenceMs:1}));});`)
  let ready=0,results=0
  const worker=new DiarizationWorker(()=>({command:process.execPath,args:[script,flag],cwd:folder,env:process.env}),()=>{results++},m=>{if(m.includes('active'))ready++})
  try{
    await until(()=>ready===1)
    worker.offer({source:'system',startSample:0,pcm:Buffer.alloc(64000),queuedAt:performance.now()})
    await until(()=>ready===2)
    worker.offer({source:'system',startSample:64000,pcm:Buffer.alloc(64000),queuedAt:performance.now()})
    await until(()=>results===1)
    expect(worker.metrics.restarts).toBe(1)
  }finally{await worker.close();rmSync(folder,{recursive:true,force:true})}
})
