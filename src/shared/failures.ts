export type FailureId='MIC_PERMISSION'|'MIC_MISSING'|'SYSTEM_AUDIO'|'MODEL_MISSING'|'ENGINE_STOPPED'|'DISK_FULL'|'HOTKEY_CONFLICT'|'INTERNET'|'NOTES_FAILED'|'BACKLOG'|'INTERRUPTED'|'EXPORT_FAILED'|'OTHER'
export interface FailureHelp {id:FailureId;title:string;recovery:string;view:'help'|'settings'|'transcription'|'ai'|'library';action?:'microphone-privacy'|'restart-speech'}
const catalogue:[RegExp,FailureHelp][]=[
  [/microphone.*(?:permission|denied)|NotAllowedError/i,{id:'MIC_PERMISSION',title:'Microphone permission is unavailable',recovery:'Open microphone privacy settings',view:'settings',action:'microphone-privacy'}],
  [/no (?:input device|microphone)|microphone.*(?:disconnect|not found)|NotFoundError/i,{id:'MIC_MISSING',title:'Microphone is unavailable',recovery:'Select a microphone in Settings while paused',view:'settings'}],
  [/system audio.*(?:unavailable|fail)|meeting (?:audio|capture).*(?:unavailable|fail)|output monitor.*(?:fail|timed out)/i,{id:'SYSTEM_AUDIO',title:'Meeting audio could not be captured',recovery:'Review audio setup and output-device guidance',view:'help'}],
  [/model.*(?:not installed|missing|no longer installed)|selected speech model/i,{id:'MODEL_MISSING',title:'Speech model is not installed',recovery:'Open model configuration and download guidance',view:'transcription'}],
  [/sidecar.*(?:limit|unavailable|stopped|exit|failed)|speech engine.*(?:crash|stopped|failed)|local speech is unavailable/i,{id:'ENGINE_STOPPED',title:'Speech engine stopped unexpectedly',recovery:'Restart local speech after stopping capture',view:'settings',action:'restart-speech'}],
  [/ENOSPC|disk full|not enough storage|low storage/i,{id:'DISK_FULL',title:'Storage needs attention',recovery:'Review storage and free space',view:'settings'}],
  [/shortcut.*(?:in use|conflict|unavailable)|hotkey.*(?:conflict|unavailable)|could not.*register/i,{id:'HOTKEY_CONFLICT',title:'A shortcut could not be registered',recovery:'Change the shortcut or use the tray',view:'settings'}],
  [/internet|network.*(?:fail|disconnect)|cloud.*(?:unavailable|disconnect)|Deepgram connection failed/i,{id:'INTERNET',title:'Cloud connection is unavailable',recovery:'Review transcription and provider connection guidance',view:'help'}],
  [/notes.*(?:failed|could not|timed out)|validation twice|Ollama.*(?:unavailable|not responding)|provider.*(?:unavailable|rejected)/i,{id:'NOTES_FAILED',title:'Notes could not be generated',recovery:'Check AI Provider, then regenerate from Library',view:'ai'}],
  [/backlog|falling behind|queued on disk|inference queue|transcription is behind/i,{id:'BACKLOG',title:'Transcription is falling behind',recovery:'Review a lighter local model or Online mode',view:'transcription'}],
  [/interrupted|recover.*meeting|previous session.*unexpected/i,{id:'INTERRUPTED',title:'A meeting needs recovery',recovery:'Open Library and recover committed data',view:'library'}],
  [/export.*(?:fail|could not)|file could not be saved|writable destination|EACCES/i,{id:'EXPORT_FAILED',title:'The export could not be saved',recovery:'Choose another writable export location',view:'library'}]
]
export function failureHelp(message:string):FailureHelp{return catalogue.find(([pattern])=>pattern.test(message))?.[1]??{id:'OTHER',title:'Vinxa needs attention',recovery:'Open troubleshooting and diagnostics guidance',view:'help'}}
