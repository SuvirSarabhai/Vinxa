# AUD-12 validation — 2026-12-02–03

Validation host: Windows `10.0.26300.0`, x64. Results below distinguish synthetic checks from real meetings. Real meeting audio/transcripts were not recorded for this validation.

## December 3 correction: repeated backwards-clock fallback

The earlier isolation tests exercised native output without the production PCM bridge. A live reproduction through `MeetingPcmBridge` exposed a gap in that coverage: consecutive 480-frame process-loopback packets both had device position `0`, while their valid QPC timestamps advanced by 10 ms. The bridge rejected the second packet with `Meeting audio clock moved backwards`, causing the supervisor to exhaust its retries and activate all-system fallback.

The helper now counts actual drained frames before queue drops instead of publishing the virtual client's non-advancing device position. QPC remains the measured acquisition time. The bridge compares packet-start timestamps so small timing jitter does not look like backwards acquisition, and it reanchors on driver discontinuities even when its frame counter remains contiguous.

Validation after the fix:

- Native helper compilation, TypeScript typecheck and production app build passed.
- Full TypeScript suite: **468 passed, four existing skips**. New regressions cover timestamp jitter and driver-discontinuity reanchoring; existing backwards/corrupt timestamp checks still pass.
- `node scripts/test-meeting-audio.cjs` now exercises native decoding **and the production resampler**. Passed with 4.92 seconds of native audio, 50 monotonic 16 kHz frames, and unrelated/selected tone ratio **−81.07 dB**. Report: `tmp/aud12-spike/result.json`.
- `node scripts/test-meeting-supervisor.cjs` uses the real Electron `MeetingProcessCapture`, helper creation-time validation, native process loopback, resampling and stop cleanup. Passed with 50 monotonic frames, status progressing from waiting to capturing, **zero failures and zero fallbacks**, and unrelated/selected tone ratio **−87.43 dB**. Report: `tmp/aud12-supervisor/result.json`.
- Both live tests selected a synthetic playback process; no microphone, real meeting audio, transcript or cloud service was used. Tests ran after the user's recording was stopped.

The following sections retain the earlier implementation's historical validation and live-call limitations. This correction is built for development at `build/meeting-audio/vinxa-meeting-audio.exe`; existing packaged installers must be rebuilt to include it.

## Existing behavior and automated tests

- TypeScript typecheck passed.
- Full Vitest suite: **387 passed, 4 skipped** (61 passing files, 3 skipped files). Three real-sidecar test files / four tests remain skipped under their existing opt-in conditions.
- `.venv/Scripts/python.exe -m pytest sidecar harness -q`: **318 passed in 11.43 seconds**.
- Capture tests cover unchanged microphone device/gain routing, separate Remote routing, timing/continuity, repeated pause/resume, app selection, unsupported-platform fallback, helper retry exhaustion, restarted PID selection, dedicated-browser replacement refusal, slow consumers, prolonged silence, a simulated hour of heartbeats, suspend/resume, and stop cleanup.
- UI rendering tests cover explicit app choice, the meeting default, browser scope text, pre-consent fallback explanation, and a fallback warning independent of transient notices.
- `node scripts/smoke-meeting-ui.cjs`: **8 interactive checks passed**, using the real Setup/status components with synthetic discovery responses. Ambiguous selection, both browser warnings, system-mode confirmation, single-active preselection, unsupported-Windows disabling, a 440 px overlay without horizontal overflow, and absence of renderer exceptions were checked. Screenshots in `tmp/aud12-ui` were visually inspected. This harness opens no audio device.
- The pre-existing 14-file diff hash matched before and after implementation. No speech/VAD/diarization/persistence code was changed by this task. Passing regression tests is not a claim of an unperformed physical microphone/live-call test.

## Native spike and unrelated-app exclusion

`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-audio-test-tone.ps1`, followed by `node scripts/test-meeting-audio.cjs`.

Passed on Windows: two independent native playback processes produced 440 Hz (selected) and 880 Hz (unrelated) simultaneously. Captured 4.88 seconds, 936,960 bytes, 48 kHz stereo PCM16. Selected amplitude `0.0915307691`, unrelated amplitude `0.00000818225`, unrelated-to-selected ratio **−80.97 dB**. The saved WAV was measured spectrally. No transcription was run on the tones.

The requested initial hardcoded **Teams PID** spike was not possible because no Teams process/call was available. The synthetic PID spike validates the native API path and WAV exclusion, not Teams-specific behavior. Implementation proceeded with this limitation explicitly recorded.

## Teams desktop

**Not run.** No Teams desktop call was available. New/classic Teams detection and restarted-target selection have automated coverage. Other-app music absence from saved Teams audio and transcript remains unverified.

## Zoom desktop

**Not run.** No Zoom desktop call was available. Zoom selection and fallback wiring have automated coverage. Other-app music absence from saved Zoom audio and transcript remains unverified.

## Meet in a Vinxa browser profile

**Real Meet call not run.** Live synthetic browser tests used disposable profiles, local Web Audio pages and the same process-tree API, including native creation-time identity checks. Both headless and regular-window isolation were exercised; final regular-window results are recorded below. No Google login or meeting was used.

The requested exclusion of another tab in that same profile **fails by design of process-tree capture**: the second tab is included. This limitation is visible in Setup and documented; this acceptance condition is not claimed complete.

## Meet in a normal Chrome profile

**Real Meet call / user's actual profile not run.** Capturing a normal profile is implemented with the explicit other-tabs warning. Browser tests use fresh synthetic profiles rather than reading or recording the user's tabs. The live synthetic same-profile second-tab test confirms inclusion, as expected.

## Teams web

**Not run.** Teams link validation, title recognition, separate-profile launch and scope warnings are implemented. Real Teams web audio and transcript exclusion remains unverified.

## Zoom web

**Not run.** Zoom link validation (including regional subdomains), title recognition, separate-profile launch and scope warnings are implemented. Real Zoom web audio and transcript exclusion remains unverified.

## Installed Chrome and Edge process isolation

`node scripts/test-meeting-browser.cjs` starts two disposable browser trees with local synthetic audio, captures one, then adds another tab to that captured tree. No real meeting and no microphone are involved.

| Browser | Installed version | Selected 440 Hz | Other-profile 880 Hz | Other / selected | Same-profile second-tab 660 Hz | Result |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Chrome | 158.0.8127.89 | 0.0800002533 | 0.0000230723 | −70.80 dB | 0.0799488887 | Separate profile excluded; second tab included |
| Edge | 158.0.4370.45 | 0.0800105778 | 0.00000744491 | −80.63 dB | 0.0800235599 | Separate profile excluded; second tab included |

These final regular-window measurements used the **packaged helper** with `--created` identity validation. Test-only browser automation drives synthetic pages, not meeting apps; no UI automation dependency was added to production.

## Device switching, including Bluetooth

**Physical hardware test not run.** Process loopback is endpoint-independent per Microsoft. All-system output reconnection is implemented; capture tests exercise the output-change callback. Actual speaker/headset/Bluetooth route changes need live Windows testing, including inspection of saved audio and transcript continuity.

## Closing and reopening an app; helper crash

**Automated tests passed.** Tests simulate target PID replacement, helper exits, three retries and visible all-system fallback, refusal to substitute an unrelated browser tree, and no callbacks after stop. Actual Teams/Zoom close/reopen and externally killing the helper during a live call were not run.

## One-hour call

**Real one-hour call not run.** A simulated hour of silence/heartbeats passes without helper restart or fallback. Queue bounds and large timestamp gaps are tested. This does not establish one-hour physical audio quality, memory stability or transcript fidelity.

## Sleep/resume

**Automated lifecycle test passed; physical sleep/resume not run.** Native helper stop/reconnect, power-listener removal and long timeline gaps are covered. Actual laptop sleep, Bluetooth reconnection and resumed meeting audio remain unverified.

## Unsupported Windows version

**Automated tests passed.** Build `19041` is rejected, `20348` and `26300` accepted; non-Windows rejected. Coordinator test verifies original all-system fallback with no native capture start. No older Windows VM was available.

## Packaging

The final Windows directory build succeeded. `node scripts/smoke-meeting-package.cjs 'release/aud12-final/win-unpacked/Vinxa Desktop.exe'` launched the final packaged app with a disposable profile, confirmed `app.isPackaged`, called native discovery through preload/main, and verified no capture windows were created. The helper is in `release/aud12-final/win-unpacked/resources/meeting-audio`, outside `app.asar`.

Running the synthetic spike against the final bundled executable passed: 3.98 seconds, 764,160 PCM bytes; target amplitude `0.0789451047`, unrelated amplitude `0.0000201944`, ratio **−71.84 dB**. This ran during archive load and is an exclusion check, not a long-duration fidelity test. An earlier bundled-helper run captured 4.89 seconds / 938,880 bytes at **−74.47 dB**. These checks establish that the packaged helper executes and isolates synthetic processes. They do not establish packaged real-call transcription.

The default NSIS build completed in `release/aud12`; an earlier portable compression attempt there was stopped and superseded by the final source build in `release/aud12-final`. Only the final directory is the deliverable. Validation packaging reused existing sidecar/diarization build artifacts, without modifying or rebuilding those engines. `package:win` is wired to rebuild the helper before the existing sidecar build for a full release. No installer was installed over the user's app; no signing certificate was available. Clean-machine installation, real-call packaged speech and signed-release testing remain outstanding.

Final `electron-builder --win nsis portable --x64 --config.compression=store --config.directories.output=release/aud12-final` exited **0**. Both `Vinxa Desktop-0.1.0-setup.exe` and `Vinxa Desktop-0.1.0-portable.exe` were generated unsigned. The unpacked final app was launch-tested; installer installation and portable-wrapper launch were not performed. Build and bundled helper SHA-256 match: `4AFC154091E471033D7DF27861DC293D3D85ECCFA6E7C09F1C30BBED0E112763`.

## Reproducing checks

```powershell
pnpm audio:build
pnpm typecheck
pnpm test
.venv/Scripts/python.exe -m pytest sidecar harness -q
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-audio-test-tone.ps1
node scripts/test-meeting-audio.cjs
node scripts/test-meeting-browser.cjs
node scripts/smoke-meeting-ui.cjs
pnpm build
pnpm exec electron-builder --win nsis portable --x64 --config.compression=store --config.directories.output=release/aud12-final
node scripts/smoke-meeting-package.cjs 'release/aud12-final/win-unpacked/Vinxa Desktop.exe'
node scripts/test-meeting-audio.cjs release/aud12-final/win-unpacked/resources/meeting-audio/vinxa-meeting-audio.exe
```

Synthetic test audio is audible. Artifacts/profile fixtures are in ignored `tmp/aud12-*`; build binaries are ignored. Review each real app case separately with headphones and simultaneous music/YouTube in an unrelated app. Listen to its saved `system.wav` and inspect the transcript, then repeat device switching, app restart, helper termination, sleep/resume and a real hour-long call. Record pass/fail for each without treating synthetic or mocked checks as a substitute.
