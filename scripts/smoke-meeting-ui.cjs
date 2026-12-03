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
window.vinxaPhase2={acknowledgeConsent:async()=>({sessionId:'00000000-0000-4000-8000-000000000001',token:'00000000-0000-4000-8000-000000000002'}),discoverMeetingAudio:async()=>({supported:!query.has('unsupported'),reason:query.has('unsupported')?'Requires Windows build 20348':'',candidates:query.has('single')?[candidates[0]]:candidates}),launchMeetingBrowser:async()=>candidates[2]}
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
    const picker = page.getByLabel('Capture audio from', { exact: true })
    await picker.getByRole('option', { name: /Teams test/ }).waitFor({ state: 'attached' })
    assert.equal(await picker.inputValue(), '', 'Ambiguous active apps require a choice')
    await picker.selectOption('chrome.exe:2:20')
    await page.getByRole('alert').filter({ hasText: 'Other tabs in your normal browser profile' }).waitFor()
    await picker.selectOption('chrome.exe:3:30')
    await page.getByRole('alert').filter({ hasText: 'Every tab in this profile may be captured' }).waitFor()
    await page.screenshot({ path: join(directory, 'setup.png'), fullPage: true })
    await page.getByLabel('Capture mode', { exact: true }).selectOption('system')
    await page.getByLabel('I understand and confirm that I have obtained the required consent from the meeting participants.').check()
    await page.getByRole('button', { name: 'Agree and Start Recording', exact: true }).click()
    assert.equal((await page.evaluate(() => window.lastCommand)).config.captureMode, 'system')
    await page.goto(url + '?single')
    await page.waitForFunction(() => document.querySelector('[aria-label="Capture audio from"]')?.value === 'ms-teams.exe:1:10')
    await page.goto(url + '?unsupported')
    await page.waitForFunction(() => document.querySelector('[aria-label="Capture mode"]')?.value === 'system')
    assert.equal(await page.getByRole('option', { name: 'Meeting app only', exact: true }).isDisabled(), true)
    await page.goto(url + '?online')
    await page.getByRole('heading', { name: 'Before You Start Recording', exact: true }).waitFor()
    await picker.getByRole('option', { name: /Teams test/ }).waitFor({ state: 'attached' })
    await page.getByLabel('I understand and confirm that I have obtained the required consent from the meeting participants.').check()
    assert.equal(await page.getByRole('button', { name: 'Agree and Start Recording', exact: true }).isDisabled(), true, 'Online capture needs a selected meeting app too')
    await picker.selectOption('ms-teams.exe:1:10')
    await page.getByRole('button', { name: 'Agree and Start Recording', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => ({ mode: window.lastCommand.config.captureMode, target: window.lastCommand.config.meetingTargetId })), { mode: 'meeting', target: 'ms-teams.exe:1:10' })
    await page.goto(url + '?online&unsupported')
    await page.waitForFunction(() => document.querySelector('[aria-label="Capture mode"]')?.value === 'system')
    await page.getByLabel('I understand and confirm that I have obtained the required consent from the meeting participants.').check()
    await page.getByRole('button', { name: 'Agree and Start Recording', exact: true }).click()
    assert.equal((await page.evaluate(() => window.lastCommand)).config.captureMode, 'system')
    await page.goto(url + '?online')
    await page.getByLabel('Include system audio', { exact: false }).uncheck()
    await page.getByLabel('I understand and confirm that I have obtained the required consent from the meeting participants.').check()
    await page.getByRole('button', { name: 'Agree and Start Recording', exact: true }).click()
    assert.equal((await page.evaluate(() => window.lastCommand)).config.systemAudioEnabled, false)
    await page.setViewportSize({ width: 440, height: 130 }); await page.goto(url + '?overlay')
    await page.getByText('Capturing: Chrome (Vinxa profile — all tabs)', { exact: false }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Narrow overlay must not overflow horizontally')
    await page.screenshot({ path: join(directory, 'overlay.png') })
    await page.goto(url + '?overlay&online')
    await page.getByText('Online · Deepgram', { exact: false }).waitFor()
    await page.getByText('Capturing: Chrome (Vinxa profile — all tabs)', { exact: false }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Online overlay must not overflow horizontally')
    assert.deepEqual(errors, [])
    const result = { passed: true, checks: ['Ambiguous app choice', 'Normal-browser warning', 'Dedicated-profile all-tabs warning', 'Explicit all-system confirmation', 'Single active app preselection', 'Unsupported-Windows mode disabled', 'Online meeting-only consent and target selection', 'Online system fallback and microphone-only consent', 'Offline and online capture status with 440px overlay without horizontal overflow', 'No renderer exceptions'], audioCaptured: false }
    await writeFile(join(directory, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2))
  } finally { await browser.close(); await server.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
