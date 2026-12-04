/// <reference types="vite/client" />

import type { DesktopApi } from '../../shared/contracts'
import type { Phase2Api } from '../../shared/phase2'
import type { MeetingsApi } from '../../shared/meetings'
import type { Phase5Api } from '../../shared/phase5'

declare global {
  interface Window { vinxaLocalTeam: import('../../shared/local-team').LocalTeamApi }
  interface Window { vinxaAudioImport: import('../../shared/audio-import').AudioImportApi; vinxa: DesktopApi; vinxaPhase2: Phase2Api; vinxaMeetings: MeetingsApi; vinxaPhase5: Phase5Api }
}

