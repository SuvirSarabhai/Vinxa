const assert = require('node:assert/strict')
const { mkdtemp, mkdir, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { _electron } = require('playwright-core')
async function main() {
  const profile = await mkdtemp(join(tmpdir(), 'vinxa-aud12-package-'))
  await writeFile(join(profile, 'phase2-hotkeys.json'), JSON.stringify({ start: 'Ctrl+Alt+7', pause: 'Ctrl+Alt+8', stop: 'Ctrl+Alt+9' }))
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('VINXA_')) delete env[key]
  env.VINXA_BACKEND = 'demo'
  for (const key of ['ELECTRON_RUN_AS_NODE', 'VINXA_CAPTURE_TEST', 'VINXA_DIAGNOSTICS_DIR', 'ELECTRON_RENDERER_URL']) delete env[key]
  const desktop = await _electron.launch({ executablePath: resolve(process.argv[2] ?? 'release/aud12/win-unpacked/Vinxa Desktop.exe'), args: [`--user-data-dir=${profile}`], env, timeout: 30000 })
  try {
    const page = await desktop.firstWindow()
    await page.waitForFunction(() => window.vinxaPhase2)
    const discovery = await page.evaluate(() => window.vinxaPhase2.discoverMeetingAudio())
    assert.equal(discovery.supported, true, discovery.reason)
    const status = await desktop.evaluate(({ app, BrowserWindow }) => ({ packaged: app.isPackaged,
      resources: process.resourcesPath, profile: app.getPath('userData'), windows: BrowserWindow.getAllWindows().length }))
    assert.equal(status.packaged, true)
    assert.equal(status.profile, profile, 'Packaged smoke must use a disposable profile')
    assert.equal(status.windows, 1, 'Discovery must not start audio capture windows')
    const directory = resolve('tmp/aud12-package'); await mkdir(directory, { recursive: true })
    await page.screenshot({ path: join(directory, 'packaged-library.png'), fullPage: true })
    const result = { ...status, supported: discovery.supported, candidateCount: discovery.candidates.length,
      checks: ['Packaged Electron launched', 'Packaged native helper discovery returned valid data', 'Discovery opened no capture windows'] }
    await writeFile(join(directory, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2))
  } finally { await desktop.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
