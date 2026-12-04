require('./register-typescript.cjs')
const assert=require('node:assert/strict')
const {mkdtempSync,mkdirSync,writeFileSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join,resolve}=require('node:path')
const {_electron}=require('playwright-core')
const {MeetingStore}=require('../src/main/db/repository.ts')

async function main(){
  const profile=mkdtempSync(join(tmpdir(),'vinxa-settings-ui-')),artifacts=resolve('release/settings-ui')
  mkdirSync(artifacts,{recursive:true})
  const canary='SAVED_KEY_CANARY_NEVER_RENDER_294638',store=new MeetingStore(profile)
  // Opaque credential fixtures test configured/hidden UI, not encryption validity.
  store.setSetting('ai-key-openai',Buffer.from(canary).toString('base64'));store.close()
  writeFileSync(join(profile,'speech-connection.json'),JSON.stringify({mode:'offline',encryptedKey:Buffer.from(canary).toString('base64')}))
  writeFileSync(join(profile,'phase2-hotkeys.json'),JSON.stringify({start:'Ctrl+Alt+7',pause:'Ctrl+Alt+8',stop:'Ctrl+Alt+9'}))
  const env={...process.env,VINXA_BACKEND:'local',VINXA_SMOKE_USER_DATA:profile,HF_HUB_OFFLINE:'1'}
  if(process.env.VINXA_SMOKE_DOWNLOAD_MODEL==='1')env.VINXA_MODEL_DIR=join(profile,'model-download-cache')
  for(const name of ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','VINXA_CAPTURE_TEST'])delete env[name]
  const checks=[],errors=[];let desktop
  const select=async(page,name)=>{await page.getByRole('tab',{name,exact:true}).click();await page.locator('.module-loading-overlay').waitFor({state:'hidden'});await page.getByRole('tabpanel',{name,exact:true}).waitFor()}
  try{
    desktop=await _electron.launch({executablePath:require('electron'),args:[resolve('.')],env,timeout:60000})
    const page=await desktop.firstWindow();page.on('pageerror',error=>errors.push(error.message))
    await page.getByRole('button',{name:'Settings',exact:true}).click()
    const nav=page.getByRole('navigation',{name:'Main navigation'})
    assert.deepEqual((await nav.getByRole('button').allTextContents()).map(text=>text.trim()),['Home','Meetings','Ask Vinxa','Tools','Settings','Help'])
    const tabs=page.getByRole('tablist',{name:'Settings categories'})
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(),['General','Transcription','AI & Notes','Storage & Privacy'])
    await page.getByRole('heading',{name:'Recording folder',exact:true}).waitFor()
    await page.getByLabel('Start shortcut',{exact:true}).fill('Ctrl+Alt+K')
    await select(page,'Transcription');await select(page,'General')
    assert.equal(await page.getByLabel('Start shortcut',{exact:true}).inputValue(),'Ctrl+Alt+K')
    await page.getByLabel('Start shortcut',{exact:true}).fill('Ctrl+Alt+7')
    await page.getByRole('button',{name:'Save shortcuts',exact:true}).click()
    await page.getByText('Shortcuts saved.',{exact:true}).waitFor()
    const detection=page.getByRole('switch',{name:'Offer to record when a meeting is detected'})
    await detection.check();await page.waitForFunction(async()=>Boolean((await window.vinxaPhase5.request({type:'overview'})).detecting))
    await detection.uncheck();await page.waitForFunction(async()=>!(await window.vinxaPhase5.request({type:'overview'})).detecting)
    await page.getByRole('heading',{name:'Global keyboard shortcuts',exact:true}).scrollIntoViewIfNeeded()
    await page.screenshot({path:join(artifacts,'general.png')})
    checks.push('Six sidebar destinations, four accessible tabs, retained drafts, shortcuts, General detection toggle and recording folder')
    await select(page,'Transcription')
    await page.getByRole('heading',{name:'Local model library',exact:true}).waitFor()
    if(process.env.VINXA_SMOKE_DOWNLOAD_MODEL==='1'){
      const download=page.getByRole('button',{name:'Download Tiny English',exact:true})
      await download.click();await page.getByRole('button',{name:'Cancel download',exact:true}).click()
      await page.getByText('Download cancelled. Retry to reuse cached files.',{exact:true}).waitFor()
      await download.click()
      await page.getByText('Model installed. Select it and save your speech configuration.',{exact:true}).waitFor({timeout:240000})
      assert.equal((await page.evaluate(()=>window.vinxaPhase5.request({type:'speech-model-status'}))).modelInstallation.status,'installed')
      checks.push('Real Tiny download: cancellation, retry, isolated cache installation and refreshed availability')
    }
    await page.getByLabel('Speech mode',{exact:true}).selectOption('online')
    assert.equal(await page.getByLabel('New Deepgram API key',{exact:true}).count(),0)
    await page.getByRole('button',{name:'Replace API key',exact:true}).click()
    const input=page.getByLabel('New Deepgram API key',{exact:true})
    assert.equal(await input.getAttribute('type'),'password');assert.equal(await input.inputValue(),'')
    await page.getByRole('button',{name:'Cancel replacement',exact:true}).click()
    await page.getByLabel('Speech mode',{exact:true}).selectOption('offline')
    await page.getByRole('switch',{name:'Use base live and small after Stop'}).uncheck()
    assert.equal(await page.locator('.model-choice').count(),5)
    const models=(await page.evaluate(()=>window.vinxaPhase5.request({type:'overview'}))).speechModels
    for(const model of models)assert.equal(await page.locator(`input[name="local-speech-model"][value="${model.id}"]`).isDisabled(),!model.installed)
    assert.equal(await page.getByLabel('VAD onset',{exact:true}).isVisible(),false)
    await page.screenshot({path:join(artifacts,'transcription.png')})
    checks.push('Saved Deepgram key hidden; replacement empty/password-masked; actual installed model state and collapsed VAD')
    await select(page,'AI & Notes');await page.getByLabel('AI provider',{exact:true}).selectOption('openai')
    assert.equal(await page.getByLabel('Saved API key masked',{exact:true}).innerText(),'Configured · saved key hidden')
    assert.equal(await page.locator('#settings-panel-ai input[type="password"]').count(),0)
    await page.screenshot({path:join(artifacts,'ai-notes.png')})
    await select(page,'Storage & Privacy')
    await page.getByRole('heading',{name:'Storage usage',exact:true}).waitFor()
    assert.equal(await page.getByRole('button',{name:'Copy diagnostics',exact:true}).count(),0)
    assert.equal(await page.getByLabel('Type DELETE ALL VINXA DATA',{exact:true}).isVisible(),false)
    await page.screenshot({path:join(artifacts,'storage-privacy.png')})
    const general=page.getByRole('tab',{name:'General',exact:true});await general.focus();await general.press('ArrowRight')
    assert.equal(await page.getByRole('tab',{name:'Transcription',exact:true}).getAttribute('aria-selected'),'true')
    for(const width of [1280,900]){
      await desktop.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,760),width)
      for(const tab of ['General','Transcription','AI & Notes','Storage & Privacy']){
        await select(page,tab)
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,tab+' at '+width)
      }
    }
    assert.equal(await page.locator('body').evaluate((node,canary)=>node.innerHTML.includes(canary),canary),false)
    checks.push('Hidden LLM key, collapsed destructive controls, keyboard navigation and no overflow at 900/1280 pixels')
    await page.getByRole('button',{name:'Help',exact:true}).click()
    await page.getByRole('button',{name:'Copy diagnostics',exact:true}).click()
    assert.ok(!(await desktop.evaluate(({clipboard})=>clipboard.readText())).includes(canary))
    await page.getByRole('searchbox',{name:'Search help',exact:true}).fill('Which model should I use')
    await page.getByRole('button',{name:'Open Transcription',exact:true}).click()
    assert.equal(await page.getByRole('tab',{name:'Transcription',exact:true}).getAttribute('aria-selected'),'true')
    assert.deepEqual(errors,[])
    checks.push('Diagnostics moved to Help; existing guidance links open the correct Settings tab; no renderer errors')
    writeFileSync(join(artifacts,'report.json'),JSON.stringify({passed:true,profile,checks,errors,limits:'Synthetic credential flags only; no real key validation, network provider calls, capture, retention, deletion or encryption performed.'},null,2))
    console.log(JSON.stringify({passed:true,checks,errors},null,2))
  }catch(error){
    const page=desktop&&await desktop.firstWindow()
    if(page){await page.screenshot({path:join(artifacts,'failure.png')});console.error(JSON.stringify({errors,visibleText:(await page.locator('body').innerText()).slice(0,5000)}))}
    throw error
  }finally{await desktop?.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1})
