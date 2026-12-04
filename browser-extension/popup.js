const field = document.getElementById('connection'), status = document.getElementById('status')
chrome.storage.session.get('connection').then(value => { field.value = value.connection || '' })
document.getElementById('start').onclick = async () => {
  document.getElementById('start').disabled = true
  try {
    const connection = field.value.trim(), url = new URL(connection)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || !/^#[a-f0-9]{64}$/.test(url.hash) || url.username || url.password || url.pathname !== '/' || url.search) throw Error('Paste the connection from Vinxa.')
    const response = await fetch(url.origin + '/status', { headers: { Authorization: 'Bearer ' + url.hash.slice(1) } })
    if (!response.ok) throw Error('Connection rejected. Copy the current connection from Vinxa.')
    const state = await response.json()
    if (!state.recording) throw Error('First start recording in Vinxa with One browser tab selected.')
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    await chrome.storage.session.set({ connection })
    const result = await chrome.runtime.sendMessage({ target: 'background', type: 'start', tabId: tab.id, connection, session: state.session, sequence: state.sequence })
    if (!result?.ok) throw Error(result?.error || 'Tab capture could not start.')
    status.textContent = 'Recording this tab only. Keep Vinxa open.'
  } catch (error) { status.textContent = error.message }
  finally { document.getElementById('start').disabled = false }
}
document.getElementById('stop').onclick = async () => {
  const result = await chrome.runtime.sendMessage({ target: 'background', type: 'stop' })
  status.textContent = result?.ok ? 'Tab capture stopped.' : result?.error || 'Could not stop capture.'
}
