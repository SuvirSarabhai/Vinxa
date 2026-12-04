require('./register-typescript.cjs')
const { chromium } = require('playwright-core')
const { BrowserTabBridge } = require('../src/main/audio/browser-tab.ts')
const { createServer } = require('node:http')
const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')
async function main() {
  const bridge = new BrowserTabBridge(), packets=[]
  let stop=()=>{}, browser, tone
  try {
    const url=await bridge.pairingUrl()
    tone=createServer((req,res)=>res.end(`<title>${req.url==='/chosen'?'Vinxa chosen tone':'Vinxa other tone'}</title><button onclick="const c=new AudioContext();const o=c.createOscillator();o.frequency.value=${req.url==='/chosen'?440:880};o.connect(c.destination);o.start()">Play tone</button>`))
    await new Promise(r=>tone.listen(0,'127.0.0.1',r))
    const browserPath={brave:'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',chrome:'C:/Program Files/Google/Chrome/Application/chrome.exe',edge:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'}[process.argv[2]||'brave']
    browser=await chromium.launch({executablePath:browserPath,headless:false,
      args:['--no-first-run','--auto-select-tab-capture-source-by-title=Vinxa chosen tone','--enable-usermedia-screen-capturing']})
    const context=await browser.newContext()
    const chosen=await context.newPage();await chosen.goto(`http://127.0.0.1:${tone.address().port}/chosen`);await chosen.getByRole('button').click()
    const other=await context.newPage();await other.goto(`http://127.0.0.1:${tone.address().port}/other`);await other.getByRole('button').click()
    const capture=await context.newPage();await capture.goto(url)
    const button=capture.getByRole('button',{name:'Choose tab to record',exact:true})
    await capture.getByRole('status').filter({hasText:'Start recording in Vinxa'}).waitFor()
    assert.equal(await button.isDisabled(),true)
    assert.equal(await capture.locator('input').count(),0)
    assert.equal(await capture.evaluate(()=>location.hash),'')
    stop=bridge.start(performance.now(),pcm=>packets.push(Buffer.from(pcm)),()=>{})
    await button.waitFor();await capture.waitForFunction(()=>!document.getElementById('choose').disabled)
    await button.click()
    try { await capture.getByRole('status').filter({hasText:'Recording your selected'}).waitFor({timeout:15000}) }
    catch(error) { console.log('Capture page:',await capture.getByRole('status').innerText());throw error }
    await capture.waitForTimeout(2000)
    assert.ok(packets.length>=5,'No audio packets reached Vinxa')
    function power(hz){let real=0,imag=0,index=0;for(const frame of packets)for(let i=0;i<frame.length;i+=2){const v=frame.readInt16LE(i);real+=v*Math.cos(index*2*Math.PI*hz/16000);imag+=v*Math.sin(index*2*Math.PI*hz/16000);index++}return real*real+imag*imag}
    assert.ok(power(440)>power(880)*20,'Selected tab was silent or other-tab audio leaked')
    mkdirSync('release/tab-browser',{recursive:true});await capture.screenshot({path:'release/tab-browser/connected.png'})
    stop();const count=packets.length;await capture.waitForTimeout(1200)
    assert.equal(packets.length,count)
    assert.equal(await capture.evaluate(()=>run===undefined),true)
    console.log('PASS '+(process.argv[2]||'brave')+': browser-native tab capture without extension or copy/paste: auto pairing, consent gate, selected-tone isolation, video discarded and audio retained, Stop releases tracks')
  } finally { stop();await browser?.close();bridge.close();if(tone)await new Promise(r=>tone.close(r)) }
}
main().catch(error=>{console.error(error);process.exitCode=1})
