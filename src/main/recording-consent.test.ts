import { expect, it, vi } from 'vitest'
import { SessionController } from './session-controller'
import { RecordingConsentPrompt } from './recording-consent'
import type { RecordingBackend } from '../shared/phase2'

const config = { title: 'Consent test', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }
function fixture(show = vi.fn(async () => true)) {
  const backend: RecordingBackend = { mode:'local', start:vi.fn(async () => {}), stop:vi.fn(async () => {}), pause:async () => {}, resume:async () => {} }
  const controller = new SessionController(backend, async () => {})
  const issue = vi.spyOn(controller, 'acknowledgeConsent'), prompt = new RecordingConsentPrompt(controller, show)
  controller.requestStart()
  return { backend, controller, issue, prompt, show }
}
it('issues no token or capture until the separate confirmation has been accepted', async () => {
  let answer!: (value: boolean) => void
  const f = fixture(vi.fn(() => new Promise<boolean>(resolve => { answer = resolve })))
  const pending = f.prompt.acknowledge(config, true)
  expect(f.show).toHaveBeenCalledOnce(); expect(f.issue).not.toHaveBeenCalled(); expect(f.backend.start).not.toHaveBeenCalled()
  await expect(f.prompt.acknowledge(config, true)).rejects.toThrow('already open')
  answer(true)
  const grant = await pending
  expect(grant).not.toBeNull(); expect(f.issue).toHaveBeenCalledOnce(); expect(f.backend.start).not.toHaveBeenCalled()
  await f.controller.confirm(config, true, grant!.token)
  expect(f.backend.start).toHaveBeenCalledOnce()
})
it('cancels the session without issuing permission or starting capture when the popup is cancelled', async () => {
  const f = fixture(vi.fn(async () => false))
  expect(await f.prompt.acknowledge(config, true)).toBeNull()
  expect(f.controller.getState()).toBe('idle'); expect(f.issue).not.toHaveBeenCalled(); expect(f.backend.start).not.toHaveBeenCalled()
})
it('requires the checkbox and repeats the separate confirmation for a second session', async () => {
  const f = fixture()
  await expect(f.prompt.acknowledge(config, false)).rejects.toThrow('checkbox')
  expect(f.show).not.toHaveBeenCalled()
  const first = await f.prompt.acknowledge(config, true)
  await f.controller.confirm(config, true, first!.token); await f.controller.stop(); f.controller.requestStart()
  const second = await f.prompt.acknowledge(config, true)
  expect(second!.sessionId).not.toBe(first!.sessionId); expect(second!.token).not.toBe(first!.token); expect(f.show).toHaveBeenCalledTimes(2)
})
it('cannot authorize a replacement session after the old popup was cancelled elsewhere', async () => {
  let answer!: (value: boolean) => void
  const f = fixture(vi.fn(() => new Promise<boolean>(resolve => { answer = resolve })))
  const pending = f.prompt.acknowledge(config, true)
  f.controller.cancel(); f.controller.requestStart(); answer(true)
  expect(await pending).toBeNull(); expect(f.issue).not.toHaveBeenCalled(); expect(f.backend.start).not.toHaveBeenCalled()
})
