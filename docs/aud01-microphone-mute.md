# AUD-01 — Independent Vinxa Microphone mute

## Modified files

Implemented on branch `navya`; no commit or push. The pre-existing working-tree diff was saved at `D:\vinxa\aud01-preexisting.patch`. Existing AUD-12 work and unrelated speech/model/settings edits were retained.

| Area | Files changed for AUD-01 |
| --- | --- |
| Authority and controls | `src/main/audio/microphone-state.ts`, `src/main/hotkeys.ts`, `src/main/phase2.ts`, `src/main/session-controller.ts` |
| Capture boundary | `src/renderer/capture/worklet.ts`, `src/renderer/capture/capture.ts`, `src/main/audio/recording-capture.ts`, `src/preload/index.ts` |
| Pending Local admission | `src/main/audio/spool.ts`, `src/main/speech-backend.ts`, `src/main/sidecar-manager.ts` |
| Contracts | `src/shared/microphone.ts`, `contracts.ts`, `schemas.ts`, `ipc-channels.ts`, `phase2.ts`; generated `sidecar/wire-schema.json` |
| Sidecar transport/lifecycle | `sidecar/server.py`, `sidecar/streaming.py` |
| UI and disclosure | `src/renderer/src/ui/MicrophoneControl.tsx`, `SessionWidgets.tsx`, `Setup.tsx`, `Settings.tsx`, `Icon.tsx`; `src/renderer/src/Phase2.tsx`, `styles.css` |
| Automated checks | Microphone authority/UI tests; additions to capture/worklet/spool/hotkey/manager/controller tests; updated speech-backend test double; `sidecar/test_microphone_mute.py` |
| Integration checks | `scripts/smoke-microphone-mute.cjs`, `scripts/smoke-microphone-sidecar.cjs`; existing `scripts/smoke-ui.cjs` now expects the extra mute-control row in the collapsed overlay |

No second microphone pipeline was added. AUD-12 detection/helpers/browser selection were not changed. Recognition models, speech tuning, diarization algorithms, VAD thresholds/scoring, endpoints, and existing committed transcripts were not changed by AUD-01. Sidecar changes implement only the requested Local capture-policy barrier and stale-work admission checks; they reuse the existing source reset.

## Decisions made

**Initial state and lifetime.** `vinxaMicrophone` in Electron main is the authority for `micMuted`, `micCaptureAvailable`, `recordingActive`, epoch and transition blocking. The app starts unmuted. Mute is kept for this app lifetime across new recordings, pause/resume and device recovery. There was no existing mic-mute preference to preserve, so it is not saved across app launches. Disclosure acknowledgement uses the existing settings store; demo mode retains that acknowledgement in memory.

**One toggle.** Global `Ctrl+Alt+M`, the overlay button and tray item all dispatch the existing `phase2:command` to the same serialized `toggleMicMuted()`. The accelerator lives in `src/shared/microphone.ts`. Registration is independent of the existing three configurable shortcuts, idempotent, owned by their existing registrar, and removed on quit. Failure/conflict produces a console warning and non-blocking UI notice. Tray/overlay controls continue working. Renderers render the main snapshot and never optimistically toggle their own mute state. Reload reads that snapshot again.

**Earliest gate and transitions.** The existing AudioWorklet checks the policy before samples enter its encoder/resampler. Mute increments the Local epoch and discards the partial Local packet/history without flushing it. The renderer discards old messages and pending writes, main checks the epoch before levels or frame sinks, queued WAV writes recheck before issuing a write, and the sidecar manager removes queued Local PCM. Worklet acknowledgements are epoch-specific; stale acknowledgements cannot release new-epoch backpressure. Unmute checks the live capture track/device, verifies that availability did not change while checking, invalidates the old epoch, waits for reset barriers, then opens fresh acquisition on the same clock.

**Sidecar barrier.** The existing authenticated WebSocket carries `mic-state`; no network endpoint was added. Only Local inbox/buffer/jobs/spilled pending snapshots are discarded; already-running old work is invalidated and its results rejected. Local text events carry their capture epoch so delayed old results cannot appear after unmute. Remote source state, queues and events are untouched. The transport acknowledges the reset asynchronously so a Local processing wait cannot stop Remote socket ingestion. The cached authoritative policy is re-sent before a restarted sidecar becomes ready. Native inference already executing cannot be forcibly unwound safely; stale results are discarded rather than committed.

**Device lifetime.** The existing microphone track stays open while muted. This avoids device churn and never changes an OS mixer, meeting-app mute, or shared device setting. The worklet gate is primary. A mic fault closes only Vinxa's Local capture, marks it unavailable, retains the user's mute choice, and leaves Remote/session capture running. Reconnect uses the existing Pause/Resume or paused device-picker path. It never clears mute. Availability failure prevents unmuting until capture is usable.

**Timeline and persistence.** No muted Local PCM is sent to the sidecar or appended to the WAV. Unmute uses current measured session timestamps instead of renumbering samples. The existing positional WAV writer represents a gap before later Local audio as zero-filled/sparse silence. No synthetic silence packets are sent for transcription. If recording ends while muted, the Local WAV ends at its last captured sample; Remote continues on its own timeline. Completed packets committed before mute remain. A disk write already submitted before the mute boundary may complete; not-yet-issued queued writes and partial packets are discarded. Previously committed transcript rows remain untouched; only provisional Local captions are removed.

## Tests added / passed / failed

Twelve TypeScript tests and two Python tests were added. Coverage follows the requested cases:

| Requested check | Automated evidence |
| --- | --- |
| Shared hotkey, overlay and tray authority | Real Electron route smoke; normal and simulated-conflict runs |
| No muted Local forwarding or WAV append | Capture admission, worklet, sidecar manager and actual WAV spool tests |
| Pending Local discard / stale epoch rejection | Partial resampler reset, queued disk write skip, transport queue clear and old transcript rejection |
| Committed transcript retained | Controller test retains committed Local and Remote provisional rows while clearing Local provisional text |
| Remote continues | Local-barrier socket test receives Remote while Local reset is deliberately blocked; manager test sends Remote while Local acknowledgement is held |
| Clean unmute boundary | New-epoch worklet samples contain no old amplitude; capture test preserves exact sample positions without duplicates; WAV gap test |
| Pause/reconnect/restart persistence | Authority/device-check tests, sidecar restart test, real Electron pause/resume/new-session/reload smoke |
| Fifty rapid toggles | Authority test and real Electron IPC/overlay/tray convergence checks |
| Hotkey failure / no duplicate registration | Registrar test and simulated OS registration-conflict Electron smoke |

Final results on Windows `10.0.26300.0`, 2026-12-03:

- Typecheck and production Electron build: **passed**.
- Full Vitest suite: **399 passed, 4 skipped, 0 failed**; 63 passing files and three existing opt-in sidecar files skipped.
- Full Python sidecar/harness suite: **320 passed, 0 failed**.
- Generated wire-schema check: **passed**.
- Real Electron normal control smoke: **6 checks passed**, no renderer errors.
- Real Electron simulated hotkey-conflict smoke: **6 checks passed**; tray/overlay remain usable.
- Existing `smoke:ui`: **passed**, including shortcuts, consent, pause/resume, collapsed overlay, sizing, tray/quit and no renderer/network errors.
- Frozen speech runtime build: **passed**, using existing cached base/small files; existing speech and diarization model implementations were retained.
- Windows packaged directory build: **passed**, unsigned, at `release/aud01/win-unpacked`.
- Packaged app control smoke: **5 checks passed**, no renderer errors. It verifies initial state, overlay/main agreement, 50 toggles, reload persistence, disclosure and pause/resume/new-session preservation using a demo recording.
- Packaged frozen-sidecar smoke: **6 checks passed**, no errors: runtime startup, initial mute before readiness, unmute acknowledgement, re-mute acknowledgement, continuous Remote silence admission, clean stop.
- Twelve unrelated pre-existing speech/model/settings diff blocks were compared with the start-of-task snapshot and matched exactly. Files intentionally extended for capture/transport retain the existing changes as well.

The first full run exposed an outdated manager test double, which was updated for the new transport method. Startup timing checks that timed out while PyInstaller was consuming CPU passed when rerun with limited workers. The UI smoke harness was corrected to restore hidden test windows before reload and wait for setup navigation before cancelling it; production navigation behavior was not changed.

Commands:

```powershell
pnpm typecheck
pnpm test --maxWorkers=2
.venv/Scripts/python.exe -m pytest sidecar harness -q
node scripts/export-sidecar-schema.cjs --check
pnpm build
node scripts/smoke-microphone-mute.cjs
node scripts/smoke-microphone-mute.cjs --conflict
pnpm smoke:ui
node scripts/build-sidecar.cjs
node scripts/smoke-microphone-sidecar.cjs
pnpm exec electron-builder --win --x64 --dir --config.directories.output=release/aud01
node scripts/smoke-microphone-mute.cjs 'release/aud01/win-unpacked/Vinxa Desktop.exe'
node scripts/smoke-microphone-sidecar.cjs release/aud01/win-unpacked/resources/sidecar
```

The frozen sidecar is rebuilt because its transport contract changed. Existing cached model files are copied unchanged; no new model is downloaded. Test profiles/screenshots are in ignored `tmp/aud01-smoke`. No microphone or meeting is opened by the demo/sidecar smoke scripts. The sidecar smoke uses generated PCM silence.

## Remaining limitations

- A real Zoom/Teams/Meet call and physical hotkey injection have not been performed. The Electron smoke invokes the registered callback while windows are hidden; this verifies the production callback route, not a physical key press.
- Real microphone unplug/reconnect and Bluetooth hardware behavior need the checklist below. Automated failure/epoch checks pass.
- Muting Local does not remove a voice that returns through Remote as another participant's echo, shared audio, or playback. Use headphones to test source separation.
- The hardware microphone can remain marked "in use" because Vinxa keeps the track open while discarding Local samples.
- A packaged directory is validated, rather than installing over the user's existing application. The build is unsigned; no signing credential was available.

## Manual-test checklist status

**Not run — ready for a consented real call.** Repeat the script separately for each app:

| Meeting app | Status | Local disappears/returns | Remote uninterrupted | Meeting mic unchanged |
| --- | --- | --- | --- | --- |
| Zoom | Pending | Pending | Pending | Pending |
| Teams | Pending | Pending | Pending | Pending |
| Google Meet | Pending | Pending | Pending | Pending |

1. Launch the updated AUD-01 build, inform participants and obtain consent. Use headphones. Enable microphone and Remote/system audio; keep the chosen Remote capture mode unchanged throughout.
2. Start with Vinxa Microphone unmuted. Say "Local before mute" while another participant says "Remote before mute". Confirm separate Local/Remote transcript entries.
3. Leave the meeting app's microphone **unmuted**. Background/minimize Vinxa and press **Ctrl+Alt+M**. Confirm the overlay shows **Vinxa Microphone muted**, the tray offers **Unmute Vinxa Microphone**, and the meeting app's mute icon has not changed. Ask another participant to confirm they can still hear you.
4. Say "Local during Vinxa mute" while the participant says "Remote during Vinxa mute". The participant's Remote transcript must continue; your Local phrase must not appear.
5. Click **Unmute Vinxa Microphone** in the overlay. Say "Local after unmute"; it must return with the correct meeting timestamp. Confirm the tray now offers **Mute Vinxa Microphone** and the meeting app's mic indicator remains unchanged.
6. Toggle using the tray, then the hotkey, then the overlay. Verify both UIs agree after each. Try 50 quick presses and check the final state and uninterrupted Remote audio.
7. While Vinxa is muted, Pause and Resume, reconnect/select a mic using the existing paused controls, and reload the library renderer. Mute must stay selected. With a mic disconnect, Remote must continue and Vinxa must show unavailable. Reconnect, Pause/Resume and explicitly unmute when ready.
8. While muted, stop and start a new recording. Mute must remain selected. After quitting/relaunching Vinxa it should start unmuted. The disclosure acknowledgement should persist in a normal local profile and remain readable in Settings.
9. With Vinxa unmuted, mute **only the meeting app** and say a test phrase. Vinxa should still capture your Local voice, demonstrating independence. Restore the meeting mic afterwards.
10. Stop and inspect the saved transcript and separate microphone WAV. Listen across each mute boundary: no Local phrase from a muted interval, normal Local speech after unmute, and a correctly aligned gap. Check Remote audio/transcript through the same intervals. Record app/build, device, timestamps and pass/fail in the table above.

A sidecar-restart check can additionally be performed in a disposable test recording by restarting only its owned process; mute must remain selected and reappear in the sidecar policy before Local resumes. Do not treat passing synthetic or demo checks as a completed real-call checklist.
