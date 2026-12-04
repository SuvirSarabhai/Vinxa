const choose = document.getElementById('choose'), stopButton = document.getElementById('stop'), status = document.getElementById('status')
let token, run, state, busy = false, polling = false, notice = ''
const authorization = () => ({ Authorization: 'Bearer ' + token })
async function request(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...authorization(), ...options.headers }, signal: options.signal ?? AbortSignal.timeout(3000) })
  if (!response.ok) throw Error(response.status === 409 ? 'Vinxa recording paused or stopped. Start or resume in Vinxa, then choose your tab again.' : 'Connection unavailable. Return to Vinxa and click Open browser again.')
  return response.status === 204 ? null : response.json()
}
async function stop(message) {
  const previous = run; run = undefined
  if (previous) {
    previous.abort.abort(); previous.node?.disconnect()
    previous.stream.getTracks().forEach(track => track.stop())
    await previous.context?.close()
  }
  stopButton.disabled = true
  if (message) { notice = message; status.textContent = message }
}
async function refresh() {
  if (!token || polling || busy) return
  polling = true
  try {
    state = await request('/status')
    if (busy) return
    if (run && (!state.recording || run.session !== state.session)) await stop('Recording paused or stopped. Resume in Vinxa, then choose your tab again.')
    choose.disabled = busy || !state.recording
    if (!run && !busy && !notice) status.textContent = state.recording ? 'Connected. Choose the tab you want to record.' : 'Connected. Start recording in Vinxa to choose a tab.'
  } catch (error) { choose.disabled = true; await stop(error.message) }
  finally { polling = false }
}
choose.onclick = async () => {
  if (busy) return
  busy = true; notice = ''; choose.disabled = true
  let stream
  try {
    // The browser requires this call directly from the user's click.
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser' }, audio: { suppressLocalAudioPlayback: false },
      systemAudio: 'exclude', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude'
    })
    if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') throw Error('Please select a browser tab, rather than a window or screen.')
    if (!stream.getAudioTracks().length) throw Error('No tab audio was shared. Choose the tab again and enable Share tab audio.')
    // No video is retained, rendered, encoded, saved or sent to Vinxa.
    stream.getVideoTracks().forEach(track => track.stop())
    const claim = await request('/claim', { method: 'POST' })
    await stop()
    const current = { stream, session: claim.session, sequence: claim.sequence, abort: new AbortController(), chain: Promise.resolve(), pending: 0 }
    run = current
    current.context = new AudioContext()
    await current.context.audioWorklet.addModule('/pcm-worklet.js')
    if (run !== current) throw Error('Tab recording was cancelled.')
    const source = current.context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()))
    current.node = new AudioWorkletNode(current.context, 'vinxa-tab-pcm')
    source.connect(current.node); current.node.connect(current.context.destination)
    current.node.port.onmessage = event => {
      if (run !== current) return
      if (++current.pending > 8) { void stop('Tab audio connection is falling behind. Choose the tab again.'); return }
      const sequence = current.sequence++
      current.chain = current.chain.then(async () => {
        if (run !== current) return
        await request('/audio', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Session': current.session, 'X-Sequence': String(sequence) }, body: event.data, signal: AbortSignal.any([current.abort.signal, AbortSignal.timeout(3000)]) })
      }).catch(error => { if (run === current) void stop(error.message) }).finally(() => { current.pending-- })
    }
    stream.getAudioTracks()[0].onended = () => { if (run === current) void stop('Tab sharing ended. Choose your tab again to continue.') }
    await current.context.resume()
    status.textContent = 'Recording your selected tab’s audio. Keep this page open.'
    stopButton.disabled = false
  } catch (error) {
    if (stream && stream !== run?.stream) stream.getTracks().forEach(track => track.stop())
    notice = error.name === 'NotAllowedError' ? 'Tab selection cancelled. Choose a tab whenever you are ready.' : error.message
    status.textContent = notice
    if (run?.stream === stream) await stop(status.textContent)
  } finally { busy = false; choose.disabled = !state?.recording }
}
stopButton.onclick = () => { void stop('Tab audio stopped. Vinxa’s microphone, if enabled, is separate.') }
window.addEventListener('pagehide', () => { void stop() })
;(async () => {
  try {
    const ticket = location.hash.slice(1)
    history.replaceState(null, '', '/start')
    if (!/^[a-f0-9]{64}$/.test(ticket)) throw Error('Open this page using Open browser in Vinxa.')
    const response = await fetch('/pair', { method: 'POST', headers: { Authorization: 'Pair ' + ticket }, signal: AbortSignal.timeout(3000) })
    if (!response.ok) throw Error('This connection expired. Click Open browser in Vinxa again.')
    token = (await response.json()).token
    await refresh()
    setInterval(() => { void refresh() }, 500)
  } catch (error) { status.textContent = error.message }
})()
