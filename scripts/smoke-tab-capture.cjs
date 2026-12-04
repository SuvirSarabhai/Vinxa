require('./register-typescript.cjs')
const { chromium } = require('playwright-core')
const { BrowserTabBridge } = require('../src/main/audio/browser-tab.ts')
const { createServer } = require('node:http')
const { mkdtempSync, writeFileSync, mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
async function main() {
  const bridge = new BrowserTabBridge(), packets=[]
  const connection = await bridge.connection()
  const stop = bridge.start(performance.now(), pcm => packets.push(Buffer.from(pcm)), () => {})
  const tone = createServer((req,res)=>res.end(`<button onclick="const c=new AudioContext();const o=c.createOscillator();o.frequency.value=${req.url==='/other'?880:440};o.connect(c.destination);o.start()">Play synthetic tone</button>`))
  await new Promise(r=>tone.listen(0,'127.0.0.1',r))
  const extension = resolve('browser-extension')
  const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(),'vinxa-tab-smoke-')), {
    executablePath:'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe', headless:false,
    args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`,'--no-first-run']
  })
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:15000})
    const page=await context.newPage();await page.goto(`http://127.0.0.1:${tone.address().port}/chosen`);await page.getByRole('button').click()
    const other=await context.newPage();await other.goto(`http://127.0.0.1:${tone.address().port}/other`);await other.getByRole('button').click()
    await page.bringToFront()
    await page.title()
    await page.evaluate(()=>{document.title='Vinxa selected-tab capture test'})
    mkdirSync('tmp/tab-smoke',{recursive:true});writeFileSync('tmp/tab-smoke/connection.txt',connection)
    console.log('READY: open extension in the Vinxa selected-tab capture test browser; synthetic fixture only')
    const deadline=Date.now()+60000
    let started=false,lastError=''
    const tabId=await worker.evaluate(async()=>{const tabs=await chrome.tabs.query({active:true,currentWindow:true});return tabs[0].id})
    while(!started && Date.now()<deadline){
      const result=await worker.evaluate(async ({tabId,connection})=>{
        try{
          await ensureOffscreen()
          const streamId=await chrome.tabCapture.getMediaStreamId({targetTabId:tabId})
          const url=new URL(connection)
          const state=await(await fetch(url.origin+'/status',{headers:{Authorization:'Bearer '+url.hash.slice(1)}})).json()
          return await chrome.runtime.sendMessage({target:'offscreen',type:'start',streamId,connection,session:state.session,sequence:state.sequence})
        }catch(error){return {ok:false,error:error.message}}
      },{tabId,connection})
      started=result?.ok;lastError=result?.error
      if(!started)await page.waitForTimeout(500)
    }
    assert.ok(started,lastError)
    await page.waitForTimeout(2000)
    assert.ok(packets.length>=5,'Tab audio did not reach the desktop bridge')
    function power(hz){let real=0,imag=0,index=0;for(const frame of packets)for(let i=0;i<frame.length;i+=2){const v=frame.readInt16LE(i);real+=v*Math.cos(index*2*Math.PI*hz/16000);imag+=v*Math.sin(index*2*Math.PI*hz/16000);index++}return real*real+imag*imag}
    console.log(JSON.stringify({packets:packets.length,chosenPower:power(440),otherPower:power(880),nonzero:packets.some(p=>p.some(v=>v!==0))}))
    assert.ok(power(440)>power(880)*20,'Other tab tone leaked into selected tab')
    stop();const count=packets.length;await page.waitForTimeout(1200)
    assert.equal(packets.length,count,'Frames accepted after Stop')
    console.log('PASS real Brave extension: selected-tab 440Hz audio delivered; other-tab 880Hz excluded; Stop rejects further audio')
  } finally { await context.close();bridge.close();await new Promise(r=>tone.close(r)) }
}
main().catch(error=>{console.error(error);process.exitCode=1})
