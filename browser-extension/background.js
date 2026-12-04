let creating
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return
  creating ??= chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Capture the user-selected tab audio for a consented local Vinxa session.' }).finally(() => { creating = undefined })
  await creating
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message.target !== 'background') return
  ;(async () => {
    if (message.type === 'badge') {
      await chrome.action.setBadgeText({ text: message.text === 'REC' ? 'REC' : '' })
      await chrome.action.setBadgeBackgroundColor({ color: '#c82424' })
      return { ok: true }
    }
    if (!['start', 'stop'].includes(message.type)) throw Error('Unknown command.')
    await ensureOffscreen()
    if (message.type === 'start') message.streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: message.tabId })
    return chrome.runtime.sendMessage({ ...message, target: 'offscreen' })
  })().then(respond).catch(error => respond({ ok: false, error: error.message }))
  return true
})
