// Real Electron UI with isolated profiles. No physical audio or live cloud credentials.
require('./register-typescript.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { randomUUID } = require('node:crypto')
const { _electron } = require('playwright-core')
const { acceptRecordingConsentForFixture } = require('./smoke-helpers.cjs')
const executable = process.argv[2] && resolve(process.argv[2])
const artifacts = resolve('release/consent-home-settings', executable ? 'packaged' : 'development')
fs.mkdirSync(artifacts, { recursive: true })
const report = { passed: false, sizes: [], scroll: [], consent: [], settings: [], unverified: ['Physical Windows display scaling; effective CSS viewport sizes are exercised.'] }
function environment(profile, demo = true) {
  const value = { ...process.env }
  for (const key of Object.keys(value)) if (key.startsWith('VINXA_') || ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL'].includes(key)) delete value[key]
  Object.assign(value, { VINXA_SMOKE_USER_DATA: profile, VINXA_SIDECAR_PYTHON: join(profile, 'no-audio-python.exe'), HF_HUB_OFFLINE:'1', TRANSFORMERS_OFFLINE:'1' })
  if (demo) value.VINXA_BACKEND = 'demo'
  return value
}
async function launch(profile, demo = true) {
  const desktop=await _electron.launch({ executablePath: executable || require('electron'), args: [...(executable ? ['--user-data-dir=' + profile] : [resolve('.')]), '--force-device-scale-factor=1'], env: environment(profile, demo), timeout: 30000 })
  await acceptRecordingConsentForFixture(desktop)
  return desktop
}
async function settle(page, state) {
  await page.waitForFunction(async expected => (await window.vinxaPhase2.snapshot()).state === expected, state)
}
async function main() {
  const profile = fs.mkdtempSync(join(tmpdir(), 'vinxa-consent-ui-'))
  fs.writeFileSync(join(profile, 'phase2-hotkeys.json'), JSON.stringify({ start: 'Ctrl+Alt+7', pause: 'Ctrl+Alt+8', stop: 'Ctrl+Alt+9' }))
  let desktop = await launch(profile)
  try {
    let page = await desktop.firstWindow()
    await page.getByRole('heading', { name: 'Your meetings, remembered.', exact: true }).waitFor()
    await page.waitForFunction(async () => (await window.vinxaPhase2.snapshot()).ready)
    await page.waitForTimeout(100)
    report.minimum = await desktop.evaluate(({BrowserWindow}) => {
      const window=BrowserWindow.getAllWindows()[0], outer=window.getBounds(), inner=window.getContentBounds()
      return { window:window.getMinimumSize(), frame:[outer.width-inner.width,outer.height-inner.height] }
    })
    assert.deepEqual(report.minimum.window,[853+report.minimum.frame[0],480+report.minimum.frame[1]])
    await desktop.evaluate(({BrowserWindow}) => { const window=BrowserWindow.getAllWindows()[0]; window.setSize(...window.getMinimumSize()) })
    await page.waitForTimeout(80)
    report.minimum.client = await page.evaluate(() => [innerWidth,innerHeight])
    assert.ok(report.minimum.client[0]>=853 && report.minimum.client[1]>=480)
    for (const [width, height] of [[1366,768],[1280,720],[1920,1080],[1092,614],[1024,576],[910,512],[853,480]]) {
      await desktop.evaluate(({ BrowserWindow }, size) => { const window = BrowserWindow.getAllWindows().find(w => w.getTitle() !== 'Vinxa Transcript'); window.setMinimumSize(1,1); window.setContentSize(...size) }, [width,height])
      await page.waitForTimeout(80)
      const dimensions = await page.evaluate(() => {
        const root = document.documentElement
        const staticCards = [...document.querySelectorAll('.session-card,.audio-card,.shortcut-hints,.transcript-empty')].map(e => ({ name: e.className, scroll: e.scrollHeight, client: e.clientHeight, bounds: e.getBoundingClientRect().toJSON() }))
        const transcript = document.querySelector('.transcript')
        return { width: innerWidth, height: innerHeight, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight, scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, staticCards,
          emptyTranscript: { scroll: transcript.scrollHeight, client: transcript.clientHeight }, scrollY }
      })
      report.sizes.push(dimensions)
      await page.screenshot({ path: join(artifacts, `home-${width}x${height}.png`) })
      assert.ok(dimensions.scrollHeight >= dimensions.clientHeight, JSON.stringify(dimensions))
      assert.ok(dimensions.scrollWidth <= dimensions.clientWidth)
      assert.equal(dimensions.scrollY, 0)
      assert.ok(dimensions.emptyTranscript.scroll <= dimensions.emptyTranscript.client + 1, 'Static empty transcript must remain fully visible: ' + JSON.stringify(dimensions))
      for (const card of dimensions.staticCards) assert.ok(card.scroll <= card.client + 1, 'Static card overflow: ' + JSON.stringify(card))
    }
    await desktop.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.maximize() })
    await page.waitForTimeout(100)
    const maximized = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scrollHeight: document.documentElement.scrollHeight, clientHeight: document.documentElement.clientHeight, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }))
    assert.ok(maximized.scrollWidth <= maximized.clientWidth); report.sizes.push({ maximized: true, ...maximized })
    await page.screenshot({ path: join(artifacts, 'home-maximized.png') })
    for (const action of ['Cancel', 'native-close', 'Escape', 'backdrop']) {
      const opening = desktop.waitForEvent('window')
      await page.getByRole('button', { name: 'Start demo', exact: true }).click()
      const setup = await opening
      await setup.getByRole('dialog', { name: 'Before You Start Recording' }).waitFor()
      assert.equal(await setup.getByRole('button', { name: 'Agree and Start Recording', exact: true }).isDisabled(), true)
      assert.equal(await setup.getByRole('checkbox', { name: /I understand and confirm/ }).isChecked(), false)
      await setup.screenshot({ path: join(artifacts, `consent-${action.split(' ')[0]}.png`) })
      if (action === 'Escape') { await setup.getByRole('button',{name:'Cancel',exact:true}).focus(); await setup.keyboard.press('Escape').catch(error => { if (!setup.isClosed()) throw error }); }
      else if (action === 'backdrop') await setup.locator('.consent-backdrop').click({ position: { x: 3, y: 3 } }).catch(error => { if (!setup.isClosed()) throw error })
      else if (action === 'native-close') await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('#setup')).close())
      else await setup.getByRole('button', { name: action, exact: true }).click().catch(error => { if (!setup.isClosed()) throw error })
      await settle(page, 'idle'); for(let i=0;i<20&&desktop.windows().some(w=>w.url().endsWith('#setup'));i++) await new Promise(resolve=>setTimeout(resolve,50)); assert.equal(desktop.windows().filter(w => w.url().endsWith('#setup')).length, 0)
      report.consent.push(action)
    }
    // Requests from the main window cannot acknowledge or confirm consent.
    assert.equal(await page.evaluate(async () => { try { await window.vinxaPhase2.acknowledgeConsent({ title:'Forged', microphoneEnabled:true, systemAudioEnabled:false, microphoneDeviceId:null }); return false } catch { return true } }), true)
    assert.equal(await page.evaluate(async () => { try { await window.vinxaPhase2.command({ type:'confirm', config:{ title:'Forged', microphoneEnabled:true, systemAudioEnabled:false, microphoneDeviceId:null }, consent:true }); return false } catch { return true } }), true)
    const windowEvent = desktop.waitForEvent('window')
    await desktop.evaluate(({ BrowserWindow, Menu }) => { const window = BrowserWindow.getAllWindows()[0]; window.minimize() })
    await page.evaluate(() => window.vinxaPhase2.command({ type:'start' }))
    const setup = await windowEvent
    await setup.getByRole('dialog', { name: 'Before You Start Recording' }).waitFor()
    const native = await desktop.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(w => w.getTitle() === 'Vinxa — Setup and Consent'); return { visible:window.isVisible(), focused:window.isFocused() } })
    assert.ok(native.visible); report.consent.push('minimized main brought consent forward')
    await setup.getByRole('checkbox', { name: /I understand and confirm/ }).check()
    await setup.getByRole('button', { name: 'Agree and Start Recording', exact: true }).click().catch(error => { if (!setup.isClosed()) throw error }); await settle(page, 'recording')
    await page.reload(); await page.getByRole('heading', { name: 'Your meetings, remembered.' }).waitFor()
    assert.equal(desktop.windows().some(w => w.url().endsWith('#setup')), false); report.consent.push('active reload without popup')
    await page.evaluate(() => window.vinxaPhase2.command({ type:'pause-resume' })); await settle(page, 'paused')
    await page.evaluate(() => window.vinxaPhase2.command({ type:'pause-resume' })); await settle(page, 'recording')
    await page.evaluate(() => window.vinxaPhase2.command({ type:'stop' })); await settle(page, 'completed')
    const secondEvent = desktop.waitForEvent('window'); await page.evaluate(() => window.vinxaPhase2.command({ type:'start' })); const second = await secondEvent
    await second.getByRole('dialog').waitFor(); assert.equal(await second.getByRole('checkbox', { name:/I understand and confirm/ }).isChecked(), false)
    await second.getByRole('button', { name:'Cancel', exact:true }).click().catch(error => { if (!second.isClosed()) throw error }); await settle(page, 'idle'); report.consent.push('fresh acknowledgement on second session')
    // Real settings IPC, renderer change events, native hotkey registration and rollback.
    await page.getByRole('button', { name:'Settings', exact:true }).click()
    await page.getByLabel('Appearance', { exact:true }).selectOption('dark')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
    await page.evaluate(() => window.vinxaPhase2.command({ type:'opacity', value:.8 }))
    const before = await page.evaluate(() => window.vinxaPhase2.snapshot())
    const conflict = await desktop.evaluate(({ globalShortcut }) => globalShortcut.register('Ctrl+Alt+0', () => {})); assert.ok(conflict)
    const next = { start:'Ctrl+Alt+0', pause:'Ctrl+Alt+8', stop:'Ctrl+Alt+9' }
    assert.equal(await page.evaluate(async value => { try { await window.vinxaPhase2.command({ type:'hotkeys', value }); return false } catch { return true } }, next), true)
    const failed = await page.evaluate(() => window.vinxaPhase2.snapshot()); assert.deepEqual(failed.hotkeys, before.hotkeys); assert.equal(failed.runtimeSettings.states.hotkeys.status,'Failed')
    await desktop.evaluate(({ globalShortcut }) => globalShortcut.unregister('Ctrl+Alt+0'))
    await page.evaluate(() => window.vinxaPhase2.command({ type:'retry-setting', key:'hotkeys' }))
    const applied = await page.evaluate(() => window.vinxaPhase2.snapshot()); assert.equal(applied.hotkeys.start,'Ctrl+Alt+0'); assert.equal(applied.runtimeSettings.states.hotkeys.status,'Applied')
    report.settings.push('theme broadcast', 'opacity', 'hotkey conflict retained previous bindings', 'hotkey Retry applied')
    assert.ok(!fs.existsSync(join(profile,'consent-events.jsonl')))
    assert.ok(!fs.existsSync(join(profile,'meetings')))
    await desktop.close(); desktop = undefined
    desktop = await launch(profile); page = await desktop.firstWindow(); await page.waitForFunction(async () => (await window.vinxaPhase2.snapshot()).ready)
    const restored = await page.evaluate(() => window.vinxaPhase2.snapshot()); assert.equal(restored.runtimeSettings.theme,'dark'); assert.equal(restored.opacity,.8); assert.equal(restored.hotkeys.start,'Ctrl+Alt+0')
    report.settings.push('settings persisted across process restart')
    await desktop.close(); desktop = undefined
    // Saved content uses the production renderer/main IPC and real SQLite.
    const savedProfile = fs.mkdtempSync(join(tmpdir(),'vinxa-long-pages-')), { MeetingStore } = require('../src/main/db/repository.ts')
    const store = new MeetingStore(savedProfile), id = randomUUID()
    const config = { title:'Scrollable fixture', microphoneEnabled:true, systemAudioEnabled:true, microphoneDeviceId:null }
    for (let n=0;n<35;n++) { const identity=randomUUID(); store.create(identity,{...config,title:'Long library fixture '+n},Date.now()-n*1000);store.recording(identity,'completed',Date.now()) }
    store.create(id,config,Date.now())
    for(let n=0;n<100;n++) store.saveFinal({ id:'source-'+n, meetingId:id, source:n%2?'mic':'system',speakerId:null,text:'Long transcript passage '+n+' with enough words to exercise scrolling.',startMs:n*1000,endMs:n*1000+900,isFinal:true })
    store.recording(id,'completed',Date.now())
    store.replaceInsights(id,{summary:'Scrollable summary. '.repeat(200),notes:Array.from({length:60},(_,n)=>({title:'Topic '+n,bullets:[{text:'A long saved note for scroll verification '+n,sourceIds:['source-'+n]}]})),decisions:Array.from({length:80},(_,n)=>({text:'Saved decision '+n,atMs:n*1000})),actionItems:Array.from({length:80},(_,n)=>({task:'Saved action '+n,owner:null,due:null,status:'pending'}))},'fixture','mock')
    store.recording(id,'completed',Date.now()); store.close()
    desktop=await launch(savedProfile,false);page=await desktop.firstWindow();await page.getByRole('heading',{name:'Your meetings, remembered.'}).waitFor()
    await desktop.evaluate(({BrowserWindow})=>{const window=BrowserWindow.getAllWindows()[0];window.setContentSize(1280,720)})
    async function scrolling(name) {
      const targets=await page.evaluate(()=>[document.scrollingElement,...document.querySelectorAll('*')].filter(e=>{
        const rect=e.getBoundingClientRect(),s=getComputedStyle(e)
        return rect.width>0&&rect.height>0&&e.scrollHeight>e.clientHeight+5&&(e===document.scrollingElement||/auto|scroll/.test(s.overflowY))
      }).map(e=>{const old=e.scrollTop;e.scrollTop=20;const moved=e.scrollTop>0;e.scrollTop=old;return{class:e.className,moved,scroll:e.scrollHeight,client:e.clientHeight}}))
      assert.ok(targets.some(e=>e.moved),name+' must still scroll');report.scroll.push({name,targets})
    }
    await page.getByRole('button',{name:'Meetings',exact:true}).click();await page.getByRole('heading',{name:'Scrollable fixture',exact:true}).waitFor();await scrolling('Library')
    await page.locator('article').filter({has:page.getByRole('heading',{name:'Scrollable fixture',exact:true})}).getByRole('button',{name:'Open meeting',exact:true}).click();await page.getByRole('tab',{name:'Transcript',exact:true}).click();await scrolling('Transcript')
    for(const name of ['Notes','Decisions','Actions']){await page.getByRole('tab',{name,exact:true}).click();await scrolling(name)}
    await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('heading',{name:'Speech configuration',exact:true}).waitFor();await scrolling('Settings')
    if (executable) {
      // Real bundled model/service preparation and authenticated revision ack. No recording.
      const previous = await page.evaluate(() => window.vinxaPhase5.request({type:'overview'}))
      const value = { ...previous.speech, twoStage:false, model:'small', language:'en' }
      await page.evaluate(value => window.vinxaPhase5.request({type:'speech',value}), value)
      const current = await page.evaluate(() => window.vinxaPhase5.request({type:'overview'}))
      assert.equal(current.speechRuntime.model,'small');assert.ok(current.speechRuntime.ready)
      const state = await page.evaluate(() => window.vinxaPhase2.snapshot());assert.equal(state.runtimeSettings.states.speech.status,'Applied')
      assert.equal(state.state,'idle');report.settings.push('real packaged small model prepared, revision acknowledged and applied without restart or capture')
    }
    report.passed=true
  } finally { await desktop?.close(); fs.writeFileSync(join(artifacts,'report.json'),JSON.stringify(report,null,2)) }
  console.log(JSON.stringify(report,null,2))
}
main().catch(error=>{console.error(error);process.exitCode=1})
