let current
async function stop() {
  const run = current; current = undefined
  if (!run) return
  clearInterval(run.timer); run.abort.abort(); run.node?.disconnect()
  run.stream?.getTracks().forEach(track => track.stop())
  await run.context?.close()
  await chrome.runtime.sendMessage({ target: 'background', type: 'badge', text: '' })
}
async function start(message) {
  await stop()
  const url = new URL(message.connection), headers = { Authorization: 'Bearer ' + url.hash.slice(1) }
  const run = { abort: new AbortController(), pending: 0, sequence: message.sequence, chain: Promise.resolve() }; current = run
  try {
    run.stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: message.streamId } }, video: false })
    if (current !== run) { run.stream.getTracks().forEach(track => track.stop()); return }
    run.context = new AudioContext()
    await run.context.audioWorklet.addModule('pcm-worklet.js')
    const source = run.context.createMediaStreamSource(run.stream)
    run.node = new AudioWorkletNode(run.context, 'vinxa-tab-pcm')
    source.connect(run.node); run.node.connect(run.context.destination)
    // tabCapture suppresses normal tab playback; restore it for the attendee.
    source.connect(run.context.destination)
    run.node.port.onmessage = event => {
      if (current !== run) return
      if (++run.pending > 8) { void stop(); return }
      const sequence = run.sequence++
      run.chain = run.chain.then(async () => {
        if (current !== run) return
        const response = await fetch(url.origin + '/audio', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Session': message.session, 'X-Sequence': String(sequence) }, body: event.data, signal: run.abort.signal })
        if (!response.ok) throw Error('Vinxa is no longer accepting this tab.')
      }).catch(() => { if (current === run) void stop() }).finally(() => { run.pending-- })
    }
    run.stream.getAudioTracks()[0].onended = () => { if (current === run) void stop() }
    run.timer = setInterval(async () => {
      try {
        const response = await fetch(url.origin + '/status', { headers, signal: run.abort.signal })
        const state = await response.json()
        if (!state.recording || state.session !== message.session) { if (current === run) await stop() }
      } catch { if (current === run) await stop() }
    }, 500)
    await run.context.resume()
    await chrome.runtime.sendMessage({ target: 'background', type: 'badge', text: 'REC' })
  } catch (error) { if (current === run) await stop(); throw error }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message.target !== 'offscreen') return
  ;(message.type === 'start' ? start(message) : stop()).then(() => respond({ ok: true })).catch(error => respond({ ok: false, error: error.message }))
  return true
})
