import { expect,it } from 'vitest'
import { failureHelp } from './failures'
it.each([
 ['NotAllowedError: microphone permission denied','MIC_PERMISSION'],['No input device available','MIC_MISSING'],['Windows output monitor startup timed out','SYSTEM_AUDIO'],
 ['Speech model is not installed','MODEL_MISSING'],['Sidecar restart limit reached','ENGINE_STOPPED'],['ENOSPC: disk full','DISK_FULL'],
 ['Shortcut is already in use','HOTKEY_CONFLICT'],['Deepgram connection failed. Check internet','INTERNET'],['The notes response failed validation twice','NOTES_FAILED'],
 ['Overlapping speech is queued on disk','BACKLOG'],['Previous session was interrupted','INTERRUPTED'],['File could not be saved','EXPORT_FAILED']
])('provides a distinct recovery route for %s',(message,id)=>{const help=failureHelp(message);expect(help.id).toBe(id);expect(help.recovery).not.toBe('');expect(help.view).toBeTruthy()})
