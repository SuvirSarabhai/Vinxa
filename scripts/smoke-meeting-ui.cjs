// Renders the real Setup/status components against a fake discovery service. No audio capture.
const assert = require('node:assert/strict')
const { mkdir, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { chromium } = require('playwright-core')
async function main() {
  const root = resolve(__dirname, '..'), directory = join(root, 'tmp/aud12-ui')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'index.html'), '<html><head></head><body><div id="root"></div><script type="module" src="./fixture.tsx"></script></body></html>')
  await writeFile(join(directory, 'fixture.tsx'), `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {Setup} from '../../src/renderer/src/ui/Setup'
import {StatusBadge, ModeBadge} from '../../src/renderer/src/ui/SessionWidgets'
import '../../src/renderer/src/styles.css'
const candidates=[
 {id:'ms-teams.exe:1:10',pid:1,name:'ms-teams.exe',title:'Teams test',label:'Teams',active:true,dedicated:false},
 {id:'chrome.exe:2:20',pid:2,name:'chrome.exe',title:'Meet test',label:'Chrome (all tabs)',active:true,dedicated:false},
 {id:'chrome.exe:3:30',pid:3,name:'chrome.exe',title:'Meet test profile',label:'Chrome (Vinxa profile — all tabs)',active:false,dedicated:true}
]
const query=new URLSearchParams(location.search)
window.vinxaPhase2={acknowledgeConsent:async()=>({sessionId:'00000000-0000-4000-8000-000000000001',token:'00000000-0000-4000-8000-000000000002'}),discoverMeetingAudio:async()=>({supported:!query.has('unsupported'),reason:query.has('unsupported')?'Requires Windows build 20348':'',candidates:query.has('single')?[candidates[0]]:candidates}),launchMeetingBrowser:async()=>candidates[2],openTabBrowser:async browser=>{window.lastTabBrowser=browser}}
const snapshot={state:'awaiting-consent',mode:'local',busy:false,consentRequest:1,config:{title:'Synthetic UI check',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:null},segments:[],sessionId:null,error:null,notice:'',pauses:[],levels:{mic:null,system:null},revision:1,ready:true,hotkeys:{start:'Ctrl+Alt+7',pause:'Ctrl+Alt+8',stop:'Ctrl+Alt+9'},activeHotkeys:[],hotkeyErrors:[],collapsed:false,opacity:1,engine:{ready:true,message:'Test'}}
if(query.has('online'))snapshot.mode='online'
const overlay=query.has('overlay')
snapshot.state=overlay?'recording':'awaiting-consent'
snapshot.meetingAudio={state:'capturing',label:'Chrome (Vinxa profile — all tabs)',message:'Capturing: Chrome (Vinxa profile — all tabs)'}
createRoot(document.getElementById('root')).render(overlay?<main className="overlay-shell"><header className="overlay-drag"><span className="overlay-brand">Vinxa</span><ModeBadge snapshot={snapshot}/><StatusBadge snapshot={snapshot}/><time className="duration-small">01:00:00</time><button className="icon-button">X</button><button className="icon-button">+</button></header><button>Stop</button></main>:<Setup snapshot={snapshot} command={async value=>{window.lastCommand=value;return true}} busy={false} error=""/> )
`)
  const { createServer } = await import('vite'), react = (await import('@vitejs/plugin-react')).default
  const server = await createServer({ root, configFile: false, plugins: [react()], optimizeDeps: { entries: ['tmp/aud12-ui/index.html'], include: ['react', 'react-dom/client'] }, server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const port = server.httpServer.address().port
  const browser = await chromium.launch({ executablePath: join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 1000 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    const url = `http://127.0.0.1:${port}/tmp/aud12-ui/index.html`
    await page.goto(url)
    const mode=page.getByLabel('Capture mode',{exact:true})
    assert.equal(await mode.inputValue(),'system')
    assert.equal(await page.getByLabel('Meeting link').count(),0)
    const consent=page.getByLabel('I understand and confirm that I have obtained the required consent from the meeting participants.')
    const submit=page.getByRole('button',{name:'Agree and Start Recording',exact:true})
    await consent.check();await submit.click()
    assert.equal((await page.evaluate(()=>window.lastCommand)).config.captureMode,'system')
    await mode.selectOption('meeting')
    const picker=page.getByLabel('Capture audio from',{exact:true})
    await picker.getByRole('option',{name:/Teams test/}).waitFor({state:'attached'})
    assert.equal(await submit.isDisabled(),true)
    await picker.selectOption('chrome.exe:2:20')
    await page.getByText('Selected app captures its process tree',{exact:false}).waitFor()
    assert.equal(await submit.isDisabled(),false)
    await mode.selectOption('tab')
    assert.equal(await submit.isDisabled(),false)
    await page.getByRole('heading',{name:'One browser tab',exact:true}).waitFor()
    assert.equal(await page.getByLabel('Browser tab connection').count(),0)
    assert.equal(await page.getByRole('button',{name:'Copy tab connection'}).count(),0)
    await page.getByLabel('Tab recording browser').selectOption('brave')
    await page.getByRole('button',{name:'Open browser',exact:true}).click()
    await page.waitForFunction(()=>window.lastTabBrowser==='brave')
    await page.screenshot({path:join(directory,'setup.png'),fullPage:true})
    for(const query of ['?unsupported','?online','?online&unsupported']){
      await page.goto(url+query)
      await consent.check();assert.equal(await mode.inputValue(),'system');await submit.click()
      assert.equal((await page.evaluate(()=>window.lastCommand)).config.captureMode,'system')
    }
    await page.setViewportSize({ width: 440, height: 130 }); await page.goto(url + '?overlay')
    await page.getByText('Capturing: Chrome (Vinxa profile — all tabs)', { exact: false }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Narrow overlay must not overflow horizontally')
    await page.screenshot({ path: join(directory, 'overlay.png') })
    await page.goto(url + '?overlay&online')
    await page.getByText('Online · Deepgram', { exact: false }).waitFor()
    await page.getByText('Capturing: Chrome (Vinxa profile — all tabs)', { exact: false }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Online overlay must not overflow horizontally')
    assert.deepEqual(errors, [])
    const result = { passed: true, checks: ['Default system capture without meeting', 'Existing-app selection', 'Browser process-tree disclosure', 'No join link', 'Tab selection without call requirement', 'Online/offline system capture without meeting apps', 'Offline and online capture status with 440px overlay without horizontal overflow', 'No renderer exceptions'], audioCaptured: false }
    await writeFile(join(directory, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2))
  } finally { await browser.close(); await server.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
