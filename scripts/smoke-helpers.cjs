async function waitForSnapshot(page, predicate, timeout = 30000) {
  const deadline = Date.now() + timeout
  let latest
  while (Date.now() < deadline) {
    latest = await page.evaluate(() => window.vinxaPhase2.snapshot())
    if (predicate(latest)) return latest
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(
    'Snapshot condition timed out: ' +
      JSON.stringify({
        state: latest?.state,
        busy: latest?.busy,
        error: latest?.error,
        engine: latest?.engine,
        entries: latest?.segments.length
      })
  )
}
// Layout/controls fixtures accept the native prompt automatically. The separate
// smoke-extra-consent test exercises the actual Windows dialog and cancellation.
async function acceptRecordingConsentForFixture(desktop) {
  await desktop.evaluate(({ dialog }) => {
    const show=dialog.showMessageBox.bind(dialog)
    dialog.showMessageBox=(...args)=>args.at(-1)?.title==='Before You Start Recording'
      ? Promise.resolve({response:1,checkboxChecked:false}) : show(...args)
  })
}
module.exports = { waitForSnapshot, acceptRecordingConsentForFixture }
