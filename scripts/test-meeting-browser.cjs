// Opt-in synthetic browser isolation test. Uses disposable profiles and local data pages.
// Does not join a call, inspect the user's browser, or capture a microphone.
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { mkdir, mkdtemp, readFile, writeFile } = require('node:fs/promises')
const { existsSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { chromium } = require('playwright-core')
const root = resolve(__dirname, '..')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function launch(executable, directory) {
  const child = spawn(executable, [`--user-data-dir=${directory}`, ...(process.argv.includes('--headless') ? ['--headless=new'] : []), '--new-window', '--remote-debugging-port=0', '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', 'about:blank'], { windowsHide: true, stdio: 'ignore' })
  let browser
  try {
    for (let i = 0; i < 60; i++) {
      try {
        const [port] = (await readFile(join(directory, 'DevToolsActivePort'), 'utf8')).split('\n')
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); break
      } catch { await delay(200) }
    }
    if (!browser) throw new Error('Browser debug endpoint did not start')
    return { child, browser, context: browser.contexts()[0] }
  } catch (error) { child.kill(); throw error }
}
async function tone(context, frequency) {
  const page = await context.newPage()
  await page.goto('data:text/html,<title>Meet AUD12 synthetic audio</title>')
  await page.evaluate(async frequency => {
    const context = new AudioContext({ sampleRate: 48000 }), oscillator = context.createOscillator(), gain = context.createGain()
    gain.gain.value = 0.08; oscillator.frequency.value = frequency
    oscillator.connect(gain).connect(context.destination); oscillator.start(); await context.resume()
    window.testAudio = { context, oscillator, gain }
  }, frequency)
  return page
}
async function capture(helper, pid, duration) {
  const listed = await promisify(execFile)(helper, ['--list'], { windowsHide: true, timeout: 5000 })
  const process = JSON.parse(listed.stdout).find(item => item.pid === pid)
  if (!process) throw new Error('Spawned browser root was not found by the native detector')
  const child = spawn(helper, ['--pid', String(pid), '--created', process.created], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const pcm = []; let buffer = Buffer.alloc(0), diagnostics = ''
  child.stdin.on('error', () => {})
  child.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 32) {
      const size = buffer.readUInt32LE(4)
      if (size < 4 || size > 192000 || buffer.readUInt32LE(0) !== 0x31415856) { child.kill(); return }
      if (buffer.length < size + 32) break
      pcm.push(Buffer.from(buffer.subarray(32, size + 32))); buffer = buffer.subarray(size + 32)
    }
  })
  child.stderr.on('data', chunk => { diagnostics += chunk.toString() })
  const stop = setTimeout(() => child.stdin.end('stop\n'), duration)
  const kill = setTimeout(() => child.kill(), duration + 3000)
  const code = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done) })
  clearTimeout(stop); clearTimeout(kill)
  if (code !== 0) throw new Error(`Browser capture failed (${code}): ${diagnostics}`)
  return Buffer.concat(pcm)
}
function amplitude(pcm, frequency) {
  let cosine = 0, sine = 0
  const start = 24000, count = pcm.length / 4 - start
  for (let i = 0; i < count; i++) {
    const sample = pcm.readInt16LE((start + i) * 4) / 32768
    cosine += sample * Math.cos(2 * Math.PI * frequency * i / 48000)
    sine += sample * Math.sin(2 * Math.PI * frequency * i / 48000)
  }
  return 2 * Math.hypot(cosine, sine) / count
}
async function main() {
  const helperArg = process.argv.slice(2).find(arg => !arg.startsWith('--'))
  const helper = helperArg ? resolve(helperArg) : join(root, 'build/meeting-audio/vinxa-meeting-audio.exe')
  const directory = join(root, 'tmp/aud12-browser'); await mkdir(directory, { recursive: true })
  const results = []
  for (const [name, executable] of [
    ['Chrome', join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe')],
    ['Edge', join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe')]
  ]) {
    if (!existsSync(executable)) { results.push({ name, skipped: 'Not installed' }); continue }
    let dedicated, other
    try {
      dedicated = await launch(executable, await mkdtemp(join(directory, `${name}-dedicated-`)))
      other = await launch(executable, await mkdtemp(join(directory, `${name}-other-`)))
      await tone(dedicated.context, 440); await tone(other.context, 880)
      await delay(300)
      const isolated = await capture(helper, dedicated.child.pid, 3000)
      const target = amplitude(isolated, 440), outside = amplitude(isolated, 880)
      await tone(dedicated.context, 660); await delay(300)
      const sameTree = await capture(helper, dedicated.child.pid, 3000)
      const secondTab = amplitude(sameTree, 660)
      const result = { name, browserVersion: dedicated.browser.version(), pid: dedicated.child.pid,
        targetAmplitude: target, otherProfileAmplitude: outside, otherProfileToTargetDb: 20 * Math.log10(Math.max(1e-12, outside) / target),
        sameProfileSecondTabAmplitude: secondTab,
        separateProfileIsolationPassed: target > 0.005 && outside / target < 0.01,
        sameProfileSecondTabIncluded: secondTab > 0.005 }
      results.push(result); console.log(JSON.stringify(result))
      if (!result.separateProfileIsolationPassed || !result.sameProfileSecondTabIncluded) process.exitCode = 1
    } finally {
      await dedicated?.browser.close(); await other?.browser.close()
      dedicated?.child.kill(); other?.child.kill()
    }
  }
  await writeFile(join(directory, 'results.json'), JSON.stringify(results, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
