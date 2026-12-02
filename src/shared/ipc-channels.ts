export const ipcChannels = {
  captureMicState: 'capture:mic-state', captureMicAck: 'capture:mic-ack', captureMicCheck: 'capture:mic-check',
  diarizationCommand: 'diarization:command',
  notesEdit: 'notes:edit', notesReview: 'notes:review', notesUndo: 'notes:undo',
  refinementCommand: 'refinement:command',
  meetingsRecover: 'meetings:recover', privacyStatus: 'privacy:status', notesRetryPending: 'notes:retry-pending',
  meetingsChanged: 'event:meetings-changed', actionUpdate: 'actions:update', notesGenerate: 'notes:generate',
  recordingStart: 'recording:start', recordingPause: 'recording:pause',
  recordingResume: 'recording:resume', recordingStop: 'recording:stop',
  meetingsList: 'meetings:list', meetingsGet: 'meetings:get', meetingsSearch: 'meetings:search',
  meetingsDelete: 'meetings:delete', meetingsExport: 'meetings:export', meetingsRename: 'meetings:rename',
  speakerRename: 'speaker:rename', settingsGet: 'settings:get', settingsSet: 'settings:set',
  recordingState: 'event:recording-state', transcriptSegment: 'event:transcript-segment',
  engineStatusGet: 'engine:status', audioLevel: 'event:audio-level', engineStatus: 'event:engine-status',
  insightsReady: 'event:insights-ready', errorRaised: 'event:error',
  fixtureCommand: 'fixture:command', fixtureStatus: 'fixture:status',
  captureClock: 'capture:clock', captureReady: 'capture:ready', captureFrame: 'capture:frame',
  captureFinished: 'capture:finished', captureStop: 'capture:stop'
} as const
