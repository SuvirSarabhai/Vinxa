// Real Windows native consent dialog, isolated demo profile, no audio capture.
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync, existsSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { _electron } = require('playwright-core')
async function main() {
  const profile=mkdtempSync(join(tmpdir(),'vinxa-extra-consent-')), artifacts=resolve('tmp/extra-consent-smoke')
  mkdirSync(artifacts,{recursive:true})
  const executable=process.argv[2]&&resolve(process.argv[2]), env={...process.env}
  for(const key of Object.keys(env)) if(key.startsWith('VINXA_')||['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL'].includes(key)) delete env[key]
  Object.assign(env,{VINXA_BACKEND:'demo',VINXA_SMOKE_USER_DATA:profile})
  const app=await _electron.launch({executablePath:executable||require('electron'),args:executable?['--user-data-dir='+profile]:[resolve('.')],env})
  const report={passed:false,packaged:Boolean(executable),checks:[]}
  try {
    const page=await app.firstWindow(), pid=await app.evaluate(()=>process.pid)
    await page.getByRole('heading',{name:'Your meetings, remembered.',exact:true}).waitFor()
    await page.waitForFunction(async()=>(await window.vinxaPhase2.snapshot()).ready)
    for(const button of ['Cancel','Agree and Start Recording']) {
      const opened=app.waitForEvent('window')
      await page.evaluate(()=>window.vinxaPhase2.command({type:'start'}))
      const setup=await opened
      await setup.getByRole('dialog',{name:'Before You Start Recording'}).waitFor()
      assert.equal(await setup.getByRole('heading',{name:'Local processing',exact:true}).count(),0)
      assert.equal(await setup.getByRole('heading',{name:'Cloud speech processing',exact:true}).count(),0)
      const start=setup.getByRole('button',{name:'Agree and Start Recording',exact:true})
      assert.ok(await start.isDisabled())
      await setup.getByRole('checkbox',{name:/I understand and confirm/}).check()
      const driver=promisify(execFile)('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/test-recording-consent-dialog.ps1'),'-TargetProcessId',String(pid),'-Button',button,'-HoldMs','1500'],{windowsHide:true,timeout:30000})
      const clicking=start.click().catch(error=>{if(!setup.isClosed())throw error})
      await page.waitForTimeout(250)
      const waiting=await page.evaluate(()=>window.vinxaPhase2.snapshot())
      assert.equal(waiting.state,'awaiting-consent');assert.equal(waiting.segments.length,0)
      const result=await driver;assert.match(result.stdout, /"nativePopupFound":true/)
      await clicking
      await page.waitForFunction(async expected=>(await window.vinxaPhase2.snapshot()).state===expected,button==='Cancel'?'idle':'recording')
      report.checks.push('Actual native popup: '+button)
    }
    await page.reload();await page.getByRole('heading',{name:'Your meetings, remembered.',exact:true}).waitFor()
    assert.equal(app.windows().some(window=>window.url().endsWith('#setup')),false)
    await page.evaluate(()=>window.vinxaPhase2.command({type:'stop'}))
    assert.ok(!existsSync(join(profile,'meetings')));assert.ok(!existsSync(join(profile,'consent-events.jsonl')))
    report.checks.push('Panel removed; checkbox alone does not start; native Cancel cancels; acceptance starts; active reload adds no popup; no recording files')
    report.passed=true
  } finally {await app.close();writeFileSync(join(artifacts,executable?'packaged.json':'development.json'),JSON.stringify(report,null,2))}
  console.log(JSON.stringify(report,null,2))
}
main().catch(error=>{console.error(error);process.exitCode=1})
