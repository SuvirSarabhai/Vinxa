import type { Phase2Snapshot } from '../../../shared/phase2'
import { microphoneMuteDisclosure } from '../../../shared/microphone'
import type { CommandHandler } from './session'
import { Icon } from './Icon'

export function MicrophoneControl({ snapshot, command }: { snapshot: Phase2Snapshot; command: CommandHandler }) {
  const mic = snapshot.microphone
  if (!mic) return null
  const label = mic.micMuted || mic.blocked ? 'Unmute Vinxa Microphone' : 'Mute Vinxa Microphone'
  return <div className={`vinxa-mic-control ${mic.micMuted || mic.blocked ? 'mic-is-muted' : ''}`}>
    <button type="button" aria-label={label} aria-pressed={mic.micMuted || mic.blocked}
      title={`${label} (Ctrl + Alt + M). This does not change your meeting app's microphone.`}
      onClick={() => void command({ type: 'toggle-microphone-mute' })}>
      <Icon name={mic.micMuted || mic.blocked ? 'micOff' : 'mic'} />{label}
    </button>
    <span role="status">{mic.micMuted || mic.blocked ? 'Vinxa Microphone muted' : mic.recordingActive && mic.micCaptureAvailable
      ? 'Vinxa Microphone live' : 'Vinxa Microphone inactive'}{mic.recordingActive && !mic.micCaptureAvailable ? ' · unavailable' : ''}</span>
  </div>
}
export function MicrophoneDisclosure() {
  return <details className="mic-disclosure"><summary>About Vinxa Microphone mute</summary><p>{microphoneMuteDisclosure}</p></details>
}
