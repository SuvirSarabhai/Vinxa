import type { SessionController } from './session-controller'
import type { RecordingConfig } from '../shared/contracts'

/** Tests use the same explicit acknowledgement as the consent-window IPC. */
export function confirmWithConsent(controller: SessionController, config: RecordingConfig): Promise<void> {
  let token: string | undefined
  try { token = controller.acknowledgeConsent(config, true).token } catch { /* Let confirm report the state error. */ }
  return controller.confirm(config, true, token)
}
