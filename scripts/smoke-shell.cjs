require('./register-typescript.cjs')
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { randomUUID } = require('node:crypto')
const { _electron } = require('playwright-core')
const { MeetingStore } = require('../src/main/db/repository.ts')

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'vinxa-shell-ui-'))
  const artifacts = resolve('release/shell-ui')
  mkdirSync(artifacts, { recursive: true })
  const store = new MeetingStore(profile), id = randomUUID()
  store.create(id, { title: 'Shared navigation fixture', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }, Date.now() - 10000)
  store.recording(id, 'completed', Date.now())
  store.close()
  const env = { ...process.env, VINXA_BACKEND: 'local', VINXA_SMOKE_USER_DATA: profile, HF_HUB_OFFLINE: '1' }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'VINXA_CAPTURE_TEST']) delete env[key]
  const pages = ['Home', 'Meetings', 'Ask Vinxa', 'Tools', 'Settings', 'Help']
  const errors = [], checks = []
  let desktop
  try {
    desktop = await _electron.launch({ executablePath: require('electron'), args: [resolve('.')], env, timeout: 30000 })
    const page = await desktop.firstWindow()
    page.on('pageerror', error => errors.push(error.message))
    const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true })
    await nav.waitFor()
    assert.equal(await page.getByRole('navigation', { name: 'Recent meetings', exact: true }).count(), 0)
    await page.evaluate(() => document.fonts.ready)
    const geometry = () => page.evaluate(async () => {
      // Wait for finite color transitions while leaving loading spinners alone.
      await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
      const box = selector => {
        const node = document.querySelector(selector), rect = node.getBoundingClientRect(), style = getComputedStyle(node)
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, background: style.backgroundColor, padding: style.padding, gap: style.gap }
      }
      return {
        sidebar: box('.app-sidebar'), brand: box('.app-sidebar .brand'), record: box('.sidebar-record'), nav: box('.sidebar-nav'),
        activeColor: getComputedStyle(document.querySelector('.sidebar-nav [aria-current="page"]')).color,
        activeBackground: getComputedStyle(document.querySelector('.sidebar-nav [aria-current="page"]')).backgroundColor,
        background: getComputedStyle(document.querySelector('.app-shell')).backgroundColor
      }
    })
    for (const [width, height] of [[1366, 768], [1000, 600], [720, 768]]) {
      await page.setViewportSize({ width, height })
      let baseline
      for (const name of pages) {
        await nav.getByRole('button', { name, exact: true }).click()
        await page.locator('.module-loading-overlay').waitFor({ state: 'hidden' })
        await page.evaluate(() => scrollTo(0, 0))
        const current = await geometry()
        if (!baseline) baseline = current
        assert.deepEqual(current, baseline, name + ' changed the shared sidebar at ' + width)
        assert.equal(await page.getByRole('button', { name: 'Start recording', exact: true }).isVisible(), true)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name + ' overflow at ' + width)
        if (width === 1366) await page.screenshot({ path: join(artifacts, name.toLowerCase().replaceAll(' ', '-') + '.png') })
      }
      checks.push('Identical sidebar geometry, colors and recording action across six pages at ' + width + ' × ' + height)
    }
    await page.setViewportSize({ width: 1366, height: 768 })
    await nav.getByRole('button', { name: 'Home', exact: true }).click()
    const baseline = await geometry()
    await nav.getByRole('button', { name: 'Meetings', exact: true }).click()
    await page.getByRole('button', { name: 'Open meeting', exact: true }).click()
    await page.locator('.meeting-library-open').waitFor()
    assert.deepEqual(await geometry(), baseline, 'Opening a saved meeting changed the sidebar')
    await page.screenshot({ path: join(artifacts, 'meeting-detail.png') })
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
    const collapsed = await geometry()
    assert.equal(collapsed.sidebar.width, 64)
    for (const name of pages) {
      await nav.getByRole('button', { name, exact: true }).click()
      await page.locator('.module-loading-overlay').waitFor({ state: 'hidden' })
      await page.evaluate(() => scrollTo(0, 0))
      assert.deepEqual(await geometry(), collapsed, name + ' did not preserve collapsed navigation')
      assert.equal(await page.getByRole('button', { name: 'Start recording', exact: true }).isVisible(), true)
    }
    await page.setViewportSize({ width: 720, height: 768 })
    assert.equal(await page.locator('.app-sidebar .brand-mark').isVisible(), true)
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click()
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    let dark
    for (const name of pages) {
      await nav.getByRole('button', { name, exact: true }).click()
      await page.locator('.module-loading-overlay').waitFor({ state: 'hidden' })
      await page.evaluate(() => scrollTo(0, 0))
      const current = await geometry()
      if (!dark) dark = current
      assert.deepEqual(current, dark, name + ' changed dark navigation')
    }
    await page.screenshot({ path: join(artifacts, 'dark-shell.png') })
    checks.push('No Recent meetings section; meeting library navigation, detail shell, collapse persistence and dark theme')
    assert.deepEqual(errors, [])
    writeFileSync(join(artifacts, 'report.json'), JSON.stringify({ passed: true, checks, errors }, null, 2))
    console.log(checks.map(check => 'PASS: ' + check).join('\n'))
  } finally { await desktop?.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
