// Exercises real main/preload/UI routing using a disposable demo session; no devices open.
const assert = require('node:assert/strict')
const { mkdir, mkdtemp, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { _electron } = require('playwright-core')
async function main() {
  const root = resolve(__dirname, '..'), conflict = process.argv.includes('--conflict')
  const packaged = process.argv.slice(2).find(arg => !arg.startsWith('--'))
  const directory = join(root, 'tmp/aud01-smoke', packaged ? 'packaged' : conflict ? 'conflict' : 'normal')
  await mkdir(directory, { recursive: true })
  const profile = await mkdtemp(join(directory, 'profile-'))
  await writeFile(join(profile, 'phase2-hotkeys.json'), JSON.stringify({ start: 'Ctrl+Alt+7', pause: 'Ctrl+Alt+8', stop: 'Ctrl+Alt+9' }))
  const bootstrap = join(directory, 'bootstrap.cjs')
  await writeFile(bootstrap, `
const {app,Menu,globalShortcut}=require('electron')
app.getAppPath=()=>${JSON.stringify(root)}
global.__aud01={callbacks:new Map(),registrations:[],template:[],registered:false}
const register=globalShortcut.register.bind(globalShortcut)
globalShortcut.register=(key,callback)=>{global.__aud01.registrations.push(key);if(key==='Ctrl+Alt+M'&&${conflict})return false;const ok=register(key,callback);if(ok)global.__aud01.callbacks.set(key,callback);if(key==='Ctrl+Alt+M')global.__aud01.registered=ok;return ok}
const build=Menu.buildFromTemplate.bind(Menu)
Menu.buildFromTemplate=template=>{if(template.some(item=>/Vinxa Microphone/.test(item.label??'')))global.__aud01.template=template;return build(template)}
require(${JSON.stringify(join(root, 'out/main/index.js'))})
`)
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('VINXA_') || key === 'ELECTRON_RUN_AS_NODE' || key === 'ELECTRON_RENDERER_URL') delete env[key]
  env.VINXA_BACKEND = 'demo'; env.VINXA_SMOKE_USER_DATA = profile
  const desktop = await _electron.launch({ executablePath: packaged ? resolve(packaged) : require('electron'),
    args: packaged ? [`--user-data-dir=${profile}`] : [bootstrap], env, timeout: 30000 })
  const checks = [], errors = []
  const snapshot = page => page.evaluate(() => window.vinxaPhase2.snapshot())
  const waitMute = (page, muted) => page.waitForFunction(async muted => (await window.vinxaPhase2.snapshot()).microphone?.micMuted === muted, muted)
  try {
    const page = await desktop.firstWindow(); page.on('pageerror', error => errors.push(error.message))
    await page.waitForFunction(async () => window.vinxaPhase2 && (await window.vinxaPhase2.snapshot()).ready)
    assert.equal((await snapshot(page)).microphone.micMuted, false)
    await page.evaluate(() => window.vinxaPhase2.command({ type: 'show-overlay' }))
    let overlay
    for (let i = 0; i < 50; i++) {
      overlay = desktop.windows().find(window => window.url().endsWith('#overlay'))
      if (overlay) break
      await new Promise(done => setTimeout(done, 100))
    }
    assert.ok(overlay); await overlay.getByRole('button', { name: 'Mute Vinxa Microphone', exact: true }).waitFor()
    if (!packaged) {
      await desktop.evaluate(() => global.__aud01.template.find(item => item.label === 'Mute Vinxa Microphone').click())
      await waitMute(page, true)
      await overlay.getByRole('button', { name: 'Unmute Vinxa Microphone', exact: true }).click()
      await waitMute(page, false)
      const hooks = await desktop.evaluate(() => ({ registered: global.__aud01.registered,
        count: global.__aud01.registrations.filter(key => key === 'Ctrl+Alt+M').length }))
      assert.equal(hooks.count, 1)
      if (conflict) {
        assert.equal(hooks.registered, false)
        assert.ok((await snapshot(page)).hotkeyErrors.some(message => message.includes('Ctrl+Alt+M')))
        await page.evaluate(() => window.vinxaPhase2.command({ type: 'toggle-microphone-mute' }))
        checks.push('Hotkey conflict notice; overlay and tray still work')
      } else if (hooks.registered) {
        await desktop.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().forEach(window => window.hide()); global.__aud01.callbacks.get('Ctrl+Alt+M')() })
        await waitMute(page, true)
        checks.push('Registered global hotkey callback toggles while windows are hidden')
      } else {
        await page.evaluate(() => window.vinxaPhase2.command({ type: 'toggle-microphone-mute' }))
        checks.push('OS hotkey occupied; fallback controls verified')
      }
      checks.push('Tray, overlay, and IPC share authoritative state; one hotkey registration')
    } else {
      await overlay.getByRole('button', { name: 'Mute Vinxa Microphone', exact: true }).click()
      await waitMute(page, true); checks.push('Packaged preload, overlay, and main state agree')
    }
    await waitMute(page, true)
    const epoch = (await snapshot(page)).microphone.epoch
    await page.evaluate(async () => { await Promise.all(Array.from({ length: 50 }, () => window.vinxaPhase2.command({ type: 'toggle-microphone-mute' }))) })
    assert.equal((await snapshot(page)).microphone.epoch, epoch + 50)
    assert.deepEqual((await snapshot(page)).microphone, (await snapshot(overlay)).microphone)
    await overlay.getByRole('button', { name: 'Unmute Vinxa Microphone', exact: true }).waitFor()
    if (!packaged) await desktop.evaluate(() => {
      if (!global.__aud01.template.some(item => item.label === 'Unmute Vinxa Microphone')) throw new Error('Tray state did not converge')
    })
    checks.push('50 rapid toggles converge across main and overlay')
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.show()))
    await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.vinxaPhase2); await waitMute(page, true)
    checks.push('Renderer reload retains mute')
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.show()))
    await page.evaluate(() => window.vinxaPhase2.command({ type: 'start' }))
    let setup
    for (let i = 0; i < 50; i++) {
      setup = desktop.windows().find(window => window.url().endsWith('#setup'))
      if (setup) break
      await new Promise(done => setTimeout(done, 100))
    }
    assert.ok(setup)
    await setup.getByRole('button', { name: 'I understand', exact: true }).click()
    assert.equal((await snapshot(setup)).microphoneDisclosure, false)
    await setup.getByText('About Vinxa Microphone mute', { exact: true }).click()
    await setup.getByText(/Muting yourself in Zoom, Teams or Google Meet does not automatically mute Vinxa/).waitFor()
    checks.push('First-use disclosure acknowledgement and reread')
    await setup.screenshot({ path: join(directory, 'setup.png'), fullPage: true })
    await setup.getByLabel('I confirm that participants have been informed and consent has been obtained.').check()
    await setup.getByRole('button', { name: 'Confirm and start demo', exact: true }).click()
    await page.waitForFunction(async () => (await window.vinxaPhase2.snapshot()).state === 'recording')
    await page.evaluate(() => window.vinxaPhase2.command({ type: 'pause-resume' })); await waitMute(page, true)
    await page.evaluate(() => window.vinxaPhase2.command({ type: 'pause-resume' })); await waitMute(page, true)
    await page.evaluate(() => window.vinxaPhase2.command({ type: 'stop' }))
    await page.evaluate(() => window.vinxaPhase2.command({ type: 'start' })); await waitMute(page, true)
    let nextSetup
    for (let i = 0; i < 50; i++) {
      nextSetup = desktop.windows().find(window => window.url().endsWith('#setup'))
      if (nextSetup) break
      await new Promise(done => setTimeout(done, 100))
    }
    assert.ok(nextSetup)
    await nextSetup.getByRole('button', { name: 'Confirm and start demo', exact: true }).waitFor()
    await page.evaluate(() => window.vinxaPhase2.command({ type: 'stop' }))
    checks.push('Mute retained through pause/resume and new session')
    await overlay.screenshot({ path: join(directory, 'overlay.png') })
    assert.equal((await snapshot(page)).error, null)
    assert.deepEqual(errors, [])
    const result = { passed: true, checks, errors, audioCaptured: false, physicalKeyInjected: false, realMeetingTested: false }
    await writeFile(join(directory, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2))
  } finally { await desktop.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
