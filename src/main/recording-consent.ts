import type { RecordingConfig } from '../shared/contracts'
import { recordingConfigSchema } from '../shared/schemas'
import type { SessionController } from './session-controller'

/** The setup checkbox alone never issues recording permission. */
export class RecordingConsentPrompt {
  private pending = false
  constructor(private readonly controller: SessionController,
    private readonly show: (config: RecordingConfig) => Promise<boolean>) {}

  async acknowledge(input: RecordingConfig, consent: boolean): Promise<{ sessionId: string; token: string } | null> {
    const session = this.controller.snapshot()
    if (!consent || session.state !== 'awaiting-consent' || session.busy) throw new Error('Open recording setup and confirm its consent checkbox first.')
    if (this.pending) throw new Error('Recording consent confirmation is already open.')
    const config = recordingConfigSchema.parse(input)
    this.pending = true
    try {
      const accepted = await this.show(config)
      const current = this.controller.snapshot()
      if (current.state !== 'awaiting-consent' || current.consentRequest !== session.consentRequest) return null
      if (!accepted) { this.controller.cancel(); return null }
      return this.controller.acknowledgeConsent(config, true)
    } finally { this.pending = false }
  }
}
