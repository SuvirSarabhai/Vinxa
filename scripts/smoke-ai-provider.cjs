// Real main/preload/React, native masked entry and Windows safeStorage; synthetic provider transports.
require('./register-typescript.cjs')
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, existsSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createServer } = require('node:http')
const { _electron } = require('playwright-core')
const { MeetingStore } = require('../src/main/db/repository.ts')

async function main() {
  const executable = process.argv[2] && resolve(process.argv[2])
  const directory = resolve('tmp/ai-provider-smoke', executable ? 'packaged' : 'development')
  mkdirSync(directory, { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), 'vinxa-ai-ui-')), id = randomUUID()
  const store = new MeetingStore(profile)
  store.create(id, { title: 'AI provider acceptance fixture', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }, 1000)
  store.saveFinal({ id: 'evidence', meetingId: id, source: 'mic', speakerId: 'you', text: 'We discussed a PostgreSQL 17 migration risk. We approved PostgreSQL 17 for the backend. Rahul will migrate the backend by Friday.', startMs: 0, endMs: 1000, isFinal: true })
  store.recording(id, 'completed', 2000)
  store.replaceInsights(id, { summary: 'Saved original summary.', notes: [], decisions: [], actionItems: [] }, 'fixture', 'fixture')
  store.close()
  writeFileSync(join(profile, 'phase2-hotkeys.json'), JSON.stringify({ start: 'Ctrl+Alt+7', pause: 'Ctrl+Alt+8', stop: 'Ctrl+Alt+9' }))
  // Fail rather than take over an existing Ollama server on this machine.
  const ollama = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/api/tags') { response.end(JSON.stringify({ models: [{ name: 'vinxa-acceptance-fixture' }] })); return }
    let body = ''
    request.on('data', chunk => body += chunk)
    request.on('end', () => { const payload = JSON.parse(body); response.end(JSON.stringify({ done: true, message: { content: JSON.stringify(payload.messages.at(-1).content.includes('Connection test only') ? { ok: true } : { summary: 'We approved PostgreSQL 17 for the backend.', summarySourceId: '1', notes: [], decisions: [], actionItems: [] }) } })) })
  })
  const inProcessFixture = process.env.VINXA_SMOKE_IN_PROCESS_HTTP === '1'
  if (!inProcessFixture) await new Promise((done, reject) => { ollama.once('error', reject); ollama.listen(11434, '127.0.0.1', done) })
  const env = { ...process.env }
  for (const name of Object.keys(env)) if (name.startsWith('VINXA_') || ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL'].includes(name)) delete env[name]
  Object.assign(env, { VINXA_BACKEND: 'local', VINXA_SMOKE_USER_DATA: profile, HF_HUB_OFFLINE: '1' })
  const launch = () => _electron.launch({ executablePath: executable || require('electron'), args: executable ? ['--user-data-dir=' + profile] : [resolve('.')], env, timeout: 60000 })
  const report = { passed: false, packaged: Boolean(executable), profile, checks: [], errors: [], limitations: 'Synthetic Ollama and cloud HTTP responses. No live model generation, API credentials, physical audio capture or transcription benchmark.' }
  let desktop
  try {
    desktop = await launch()
    if (inProcessFixture) await desktop.evaluate(() => {
      const original = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        if (!url.startsWith('http://127.0.0.1:11434/')) return original(input, init)
        if (url.endsWith('/api/tags')) return Response.json({models:[{name:'vinxa-acceptance-fixture'}]})
        const body=JSON.parse(String(init.body)), prompt=body.messages.at(-1).content
        return Response.json({done:true,message:{content:JSON.stringify(prompt.includes('Connection test only') ? {ok:true} : {summary:'We approved PostgreSQL 17 for the backend.',summarySourceId:'1',notes:[],decisions:[],actionItems:[]})}})
      }
    })
    assert.equal(realpathSync.native(await desktop.evaluate(({ app }) => app.getPath('userData'))), realpathSync.native(profile))
    if (executable) {
      assert.equal(await desktop.evaluate(({ app }) => app.isPackaged), true)
      const script = join(executable, '..', 'resources/ai/api-key.ps1')
      assert.ok(existsSync(script)); assert.match(readFileSync(script, 'utf8'), /UseSystemPasswordChar = \$true/)
    }
    let page = await desktop.firstWindow(); page.on('pageerror', error => report.errors.push(error.message))
    await page.getByRole('button', { name: 'AI Provider', exact: true }).click()
    await page.getByRole('heading', { name: 'AI Provider', exact: true }).waitFor()
    const picker = page.getByRole('combobox', { name: 'AI provider', exact: true })
    await page.waitForFunction(() => !document.querySelector('[aria-label="AI provider"]').disabled)
    assert.equal(await picker.count(), 1); assert.equal(await picker.getByRole('option').count(), 4)
    assert.equal(await page.getByRole('combobox', { name: 'Notes provider', exact: true }).count(), 0)
    report.checks.push('Exactly one provider selector; four options; no per-section provider configuration')
    await page.getByRole('button', { name: 'Load available models', exact: true }).click()
    await page.getByRole('combobox', { name: 'AI model', exact: true }).selectOption('vinxa-acceptance-fixture')
    await page.getByRole('button', { name: 'Test Connection', exact: true }).click()
    await page.getByText('Connection and structured generation verified. No meeting content was sent. Save Configuration to activate this selection.', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Save Configuration', exact: true }).click()
    await page.waitForFunction(async () => (await window.vinxaMeetings.aiProvider({ type: 'view' })).view.model === 'vinxa-acceptance-fixture')
    report.checks.push('Packaged Ollama model discovery, synthetic structured connection test and saved configuration')
    // Main-only HTTP mock: the real network guard, adapters, validation and database remain in use.
    await desktop.evaluate(() => {
      const original = globalThis.fetch
      globalThis.__aiAcceptance = { requests: [], fail: false }
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        if (!/^https:\/\/api\.(groq|anthropic|openai)\.com\//.test(url)) return original(input, init)
        const state = globalThis.__aiAcceptance
        state.requests.push({ url, model: init?.body ? JSON.parse(String(init.body)).model : null })
        if (state.fail) return Response.json({}, { status: 401 })
        if (url.endsWith('/models')) return Response.json({ data: [{ id: 'acceptance-model' }] })
        const body = JSON.parse(String(init.body))
        const prompt = body.input ?? body.messages.at(-1).content
        const result = prompt.includes('Connection test only') ? { ok: true } : { summary: 'We approved PostgreSQL 17 for the backend.', summarySourceId: '1', notes: [{ title: 'Migration risk', bullets: [{ text: 'We discussed a PostgreSQL 17 migration risk.', sourceIds: ['1'] }] }], decisions: [{ text: 'We approved PostgreSQL 17 for the backend.', sourceId: '1' }], actionItems: [{ task: 'Migrate the backend', owner: 'Rahul', due: 'Friday', status: 'pending', sourceId: '1' }] }
        if (url.endsWith('/responses')) return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }] })
        if (url.endsWith('/messages')) return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'meeting_insights', input: result }] })
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] })
      }
    })
    for (const provider of ['groq', 'claude', 'openai']) {
      await picker.selectOption(provider)
      await page.getByRole('combobox', { name: 'Do you already have an API key?', exact: true }).selectOption('no')
      await page.getByRole('button', { name: 'Open official API key page', exact: true }).waitFor()
      await page.getByRole('combobox', { name: 'Do you already have an API key?', exact: true }).selectOption('yes')
      assert.equal(await page.locator('[aria-labelledby="ai-provider-heading"] input[type="password"]').count(), 0, 'Insight keys use the native secure dialog')
      await page.getByRole('checkbox', { name: /I allow meeting transcript content/ }).check()
      await page.getByRole('button', { name: 'Enter API key securely', exact: true }).click()
      const driving = promisify(execFile)('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/test-api-key-dialog.ps1')], { windowsHide: true, timeout: 120000 })
      driving.child.stdout.on('data', chunk => process.stdout.write(chunk))
      const native = await driving
      assert.equal(JSON.parse(native.stdout.trim().split(/\r?\n/).at(-1)).masked, true)
      await page.getByText('Key entered securely. Test Connection, then Save Configuration within five minutes.', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Load available models', exact: true }).click()
      await page.getByRole('combobox', { name: 'AI model', exact: true }).selectOption('acceptance-model')
      await page.getByRole('button', { name: 'Test Connection', exact: true }).click()
      await page.getByText('Connection and structured generation verified. No meeting content was sent. Save Configuration to activate this selection.', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Save Configuration', exact: true }).click()
      await page.waitForFunction(async provider => { const v = (await window.vinxaMeetings.aiProvider({ type: 'view' })).view; return v.provider === provider && v.profiles[provider].connected }, provider)
      const unchanged = await page.evaluate(id => window.vinxaMeetings.get(id), id)
      assert.equal(unchanged.insights.summary, 'Saved original summary.')
      report.checks.push(provider + ': native masked key input, structured test, secure save, model persistence, no automatic regeneration')
    }
    await page.screenshot({ path: join(directory, 'settings.png'), fullPage: true })
    await page.getByRole('button', { name: 'Meetings', exact: true }).click()
    await page.getByRole('button', { name: 'Open meeting', exact: true }).click()
    await page.getByText(/Next generation:/).waitFor()
    await page.getByRole('button', { name: 'Regenerate all notes', exact: true }).click()
    await page.waitForFunction(async id => { const v = await window.vinxaMeetings.get(id); return v.meeting.notesStatus === 'completed' && v.insights?.summary.includes('PostgreSQL') }, id)
    const before = await page.evaluate(id => window.vinxaMeetings.get(id), id)
    assert.equal(before.insights.notes.length, 1); assert.equal(before.insights.decisions.length, 1); assert.equal(before.actions[0].owner, 'Rahul')
    await desktop.evaluate(() => globalThis.__aiAcceptance.fail = true)
    await page.getByRole('button', { name: 'Regenerate all notes', exact: true }).click()
    await page.waitForFunction(async id => (await window.vinxaMeetings.get(id)).meeting.notesMessage?.includes('Previous notes retained'), id)
    const failed = await page.evaluate(id => window.vinxaMeetings.get(id), id)
    assert.deepEqual(failed.insights, before.insights); assert.deepEqual(failed.actions, before.actions); assert.deepEqual(failed.transcript, before.transcript)
    report.checks.push('All four insight sections via global OpenAI; failed auth preserves saved insights, actions and transcript without fallback')
    await desktop.close(); desktop = undefined
    const database = new MeetingStore(profile)
    const raw = JSON.stringify(database.db.prepare('SELECT * FROM settings').all())
    assert.ok(!raw.includes('vinxa-acceptance-not-real-key'))
    for (const provider of ['groq', 'claude', 'openai']) assert.ok(database.setting('ai-key-' + provider))
    database.close()
    desktop = await launch(); page = await desktop.firstWindow(); page.on('pageerror', error => report.errors.push(error.message))
    const restored = await page.evaluate(() => window.vinxaMeetings.aiProvider({ type: 'view' }))
    assert.equal(restored.view.provider, 'openai'); assert.equal(restored.view.model, 'acceptance-model')
    assert.ok(!JSON.stringify(restored).includes('vinxa-acceptance-not-real-key'))
    await page.evaluate(() => window.vinxaMeetings.aiProvider({ type: 'remove-key', provider: 'openai' }))
    assert.equal((await page.evaluate(() => window.vinxaMeetings.aiProvider({ type: 'view' }))).view.profiles.openai.keyConfigured, false)
    report.checks.push('Real Windows safeStorage encryption, database reopen, app restart, non-secret renderer views and key removal')
    assert.deepEqual(report.errors, []); report.passed = true
    console.log('PASS AI Provider packaged/native/SQLite acceptance checks with synthetic transports')
  } catch (error) { report.failure = String(error); throw error }
  finally { await desktop?.close(); if (!inProcessFixture) await new Promise(done => ollama.close(done)); writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2)) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
