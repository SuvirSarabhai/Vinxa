# Diagnose one-speaker cloud results

Cloud streams now collect a content-free summary before and after Vinxa's speaker
mapping. It records final/interim provider IDs, emitted IDs, missing labels,
duplicate finals with changed timing/speaker data, and the provider's diarizer
metadata when available. It does not retain words, transcript text, audio, API
keys, hotwords, request URLs, or device identifiers.

The app saves at most 32 connection summaries per meeting in `postprocess_chunks`
under `cloud-speaker-diagnostics`. Writes are limited to once per second per
connection, plus connection startup/shutdown. Existing meeting deletion removes
these rows. **Settings → Copy diagnostics** includes the six latest validated
summaries. These diagnostics apply to recordings made with the updated build;
they cannot recover missing provider metadata from an older recording.

## Inspect a saved recording without sending it

From the repository root:

```powershell
pnpm diagnose:cloud --meeting latest --source mic
```

This reads the completed meeting and checks its WAV format, microphone mode and
current language. It does not contact Deepgram. Use `--meeting` with a meeting
UUID to select a particular test rather than whichever meeting is newest.

Add `--check-key` to verify secure access to the configured key without uploading
audio. On Windows the replay copies only the profile's encrypted OSCrypt key into
an isolated temporary Electron profile before startup. That temporary profile is
removed when the worker exits. The original `Local State`, key and meeting are
unchanged. A different Electron profile cannot decrypt a Windows v10 credential.
The tool reports the failing stage instead of printing private native errors.

## Explicitly replay it to Deepgram

```powershell
pnpm diagnose:cloud --meeting MEETING_UUID --source mic --language hinglish --send-audio --output tmp/cloud-speaker-replay/run-1.json
```

`--send-audio` uploads the selected saved audio to Deepgram again and consumes API
credit. The configured speech account must be in Online mode. The tool decrypts
the existing key inside Electron using Windows secure storage; do not paste a
key into the command. It refuses to run during an active recording. It sends
100ms PCM frames at recording speed and uses the production `DeepgramStream`
parser. The report does not overwrite a previous report, and the saved meeting,
transcript and assignments are not modified. Select a new output filename for
each run.

The language/hotwords come from current settings (unless `--language` is given);
the original cloud request configuration was not retained for older meetings.
Saved WAV silence or mute gaps can differ from the original cloud upload timing.
The replay checks the provider-to-parser path, not rendering or database edits.

## Read the result

| Verdict | Meaning |
| --- | --- |
| `provider-produced-one-speaker` | This replay returned only one final provider identity. Vinxa preserved it. |
| `provider-separated-speakers-and-client-preserved-them` | Multiple final provider IDs reached the emitted transcript segments. |
| `provider-speaker-ids-not-emitted-review-client` | At least one observed provider ID was not emitted. Inspect changed final responses and any filtering before attributing the cause. |
| `personal-microphone-override` | This meeting used personal-mic mode, which intentionally maps microphone voices to You. |
| `provider-speaker-labels-missing` | Final words arrived without speaker labels. |
| `no-final-results` / `no-final-words` | The run provides insufficient evidence to assess speaker separation. |

`diarizer: null` means no recognized diarizer metadata was observed; it does not
by itself prove that diarization was disabled. Streaming speaker confidence is
not supplied by Deepgram. No report from this tool is a word-accuracy or
diarization-error-rate measurement.
