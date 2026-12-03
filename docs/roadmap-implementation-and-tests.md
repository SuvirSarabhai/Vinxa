# Selected roadmap: current implementation and acceptance checks

This supersedes the implementation-status conclusions in
`selected-improvements-status-2026-12-03.md`. It describes the working tree,
including earlier uncommitted changes. Code inspection is not runtime acceptance.
The initial roadmap implementation did not run builds or tests. The subsequent
[4 December fix-and-validation run](validation-fixes-2026-12-04.md) was authorized
by the user and passed the checks listed there. Model inference, encryption,
retention, profile reset and Salesforce delivery are not certified by those checks.
The commands below remain available for subsequent user-run acceptance.

## Decisions and boundaries

- Keep Ollama for local notes. No bundled llama.cpp runtime was added, per the
  user's clarification. AI-03's original runtime study is deferred.
- Salesforce is the provisional real CRM. An API connector and UI are present;
  organization setup, mapping and real delivery remain unverified.
- Encrypted storage remains opt-in Windows EFS. **SEC-07's SQLCipher database,
  per-meeting AES-GCM audio, key recovery and cryptographic deletion design are
  not implemented.** EFS must not be represented as that architecture.
- SEC-12 requires an external privacy/consent review. A checklist exists; no
  completed external review or legal-compliance claim is made.
- AUD-10 has existing offline echo filtering. Equivalent online echo suppression
  and measured duplicate/false-removal acceptance are still open. Headphones are
  recommended; unrelated system audio is not automatically a meeting participant.
- SEC-08 still needs a complete temporary-file/residue acceptance run; SEC-09
  has inventory tools, not a completed license audit or formal SBOM certification.

## User-run commands

Quit Vinxa from its tray before running checks. From `D:\Python Workspace\Vinxa`,
run each command separately and resolve failures before continuing:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm smoke:ui
pnpm smoke:phase3
pnpm smoke:phase4
pnpm dev
```

No dependency additions are required by these changes. The existing local
diarization setup is a separate opt-in download/install, described below. Smoke
tests use fixtures and substituted dialogs; they do not prove microphone quality,
real provider generation, real Salesforce delivery or Windows EFS support.

## Feature map and manual checks

Use a short known script containing a decision, a rejected proposal and an action
with an owner/due date. Compare saved audio, live text, refined text and notes;
do not judge accuracy from captions alone. Use disposable test meetings for
deletion, retention, interruption and reset checks.

| Requirement | Implemented path | What to do / expected result |
| --- | --- | --- |
| AUD-08 device recovery | Capture loss notices, continued other source, microphone reselect/Pause/Resume, native output recovery | Record both sources; unplug the microphone. The remaining source should continue and the loss should be visible. Reconnect or choose a replacement while paused, then resume. Repeat default-output change and meeting-process exit; inspect saved WAV continuity and warnings. Device/OS cases remain hardware acceptance. |
| AUD-09 audio quality | Sustained RMS/quiet and clipping notices | With real capture, speak very quietly for 10 seconds, then test an excessively loud input for 2 seconds without risking hearing. Expect distinct notices in recording/overlay and guided source-test views, at most once a minute per source. Normal silence may also cause a quiet notice; it must not be called a disconnected device. |
| AUD-10 echo filtering | Existing offline dedup | Play remote speech over speakers with mic enabled, then repeat with headphones. Compare duplicate captions and check independent near-simultaneous speech is not lost. Online parity/tuning remains open; never mark this complete solely from a mock test. |
| AUD-11 soak | Opt-in numeric recorder/report | Run the short and long checks below. Review actual audio, drops, crashes, word omissions and both Electron/Python memory separately. |
| AUD-13 suspend and power | Sleep stop/interrupted marking, resume/new-recording offer, battery warning | In the normal real profile, record both sources then suspend Windows. Resume: old meeting should need recovery and no capture should restart without consent. Choose New recording and verify a new meeting ID. On battery at or below 20%, expect a warning. Save/export important work first; abrupt power loss still needs recovery acceptance. |
| LIB-03 | Library duration/storage totals and Settings breakdown | Save two known-duration recordings. Check meeting/action counts, total hours, profile/model bytes; delete a test recording and refresh after 10 seconds. Sizes are logical bytes, not physical allocated disk size. Standard caches and configured Ollama root are counted; runtime packages/custom unconfigured locations are excluded. |
| BKM-01 / BKM-02 | Exact-time preview, pending attachment and no nearby substitution | Bookmark while captions lag; Tools should show Pending, then matching finalized text. Bookmark silence, Stop, reopen: it should show no speech rather than a nearby sentence. A faster source must not prematurely clear a slower source's pending bookmark. Verify restart persistence/export/removal. |
| AI-02 | Provider/model/scope/time/disclosure-version audit metadata | In AI Provider, approve a cloud test, save its configuration, then generate notes. Inspect the local `settings` entry `ai-consent-events` read-only: it records test/configuration/request authorization metadata, not transcript/key values. Declining consent must block cloud notes; Deepgram has its independent audio consent. |
| AI-03 | Ollama retained by user decision | Start Ollama, select an installed local model, Test Connection, Save Configuration. No bundled-runtime comparison is claimed. |
| AI-04 | Serialized background work, CPU/RAM admission and Cancel processing | Stop a recording; observe Small/speakers/notes progress. Cancel processing: saved transcript and previous notes remain, and that job should not immediately restart automatically. Explicitly generate/retry to resume. Start a new recording during processing: processing must yield before capture starts. Local notes defer below 1 GiB available RAM or above 90% sampled CPU; retry after pressure clears. |
| AI-06 | Transcription-only mode independent of Ollama | In Help's guided setup leave automatic notes off, complete setup, stop Ollama, record and save. Audio/Library/export and eligible Small/speaker post-processing should still work. Notes must explain that they are disabled. Saving a tested AI Provider configuration re-enables automatic notes. |
| DAT-01 | Off-by-default retention preview, expiring confirmation, startup/daily sweep | On a disposable profile create old completed test meetings; Settings → Storage and diagnostics → Preview retention. Cancel must retain data. Preview again and confirm: only expired completed meetings are deleted, including app migration backups containing them. Active/interrupted meetings and exported copies remain. Set 0 to disable. Errors are visible; never test first on valuable recordings. |
| DAT-02 | Storage/free-space/readiness reporting | Compare Settings totals to files in the profile and standard model caches. Refresh after 10 seconds. Linked folders are skipped. Readiness reports free drive bytes separately from used storage. |
| DAT-03 | Delete audio only, including managed inference snapshots | In a disposable completed meeting choose Delete audio only; cancel first, then confirm. WAVs/private raw snapshots should disappear; transcript, notes and text export remain. Audio paths become unavailable; refinement must not claim audio still exists. Test permissions failure and retry. |
| DAT-04 / DAT-07 | Managed meeting deletion plus honest external/SSD wording | Delete a disposable meeting after cancelling once. Verify Library/search/bookmarks/speaker data/audio disappear, including own migration backup copies containing it. External exports/cloud copies remain. Repeat after restart. File overwrite is not a forensic SSD-erasure guarantee. |
| DAT-05 | Typed and native-confirmed reset, applied on next launch | Use a disposable dev profile (instructions below). Wrong text/cancel changes nothing. Correct text + confirm schedules reset; only after tray Quit/relaunch should managed meetings/settings/credentials/consent/backups and Chromium storage be cleared. Separate models/exports stay. Reset errors must not claim all data was preserved if removal partly occurred. |
| DAT-06 | Installed uninstall-and-delete launcher | On a disposable Windows installation, ordinary uninstall should retain data. Reinstall, run installed `Uninstall-and-delete-data.cmd`; No/cancel retains data, Yes invokes the native uninstaller with default-profile removal. Verify post-uninstall residue. Custom profiles, exports and external model caches are separate. |
| DAT-08 | Pre-migration backup and export-all JSON/Markdown | Before upgrading an older-schema disposable DB, verify a `backups/before-schema-*.sqlite3` copy is made; migration failure must leave it. Settings → Export all meeting text: inspect JSON/Markdown and manifest outside profile. They exclude audio paths, settings and credentials. Cancelling should create no completed export. An interrupted export may leave a partial folder without a completed manifest. |
| HLP-01 / HLP-02 | Searchable Help/FAQ and safe diagnostics | Open sidebar Help, search mute/notes/Deepgram/encryption, test no-result text and navigation. Settings → Copy diagnostics: verify version, modes, model, storage, shortcut status and local diarization readiness; no meeting text, titles, hotwords, device IDs, paths or API keys. |
| ONB-01 | Six-step guided setup with real source-file checks | In Help expand Guided setup checks. Acknowledge privacy and independent mic mute. Run normal consented mic and system tests separately, confirm a live signal, Stop and Verify WAV for each. Demo cannot pass. Check speech, 256 MiB minimum free space, registered shortcuts, and verified notes or transcription-only. Completion requires both source checks within 24 hours; deleted test audio invalidates readiness. Enabling notes also checks provider availability again. |

### Security and errors

| Requirement | Current code / required check |
| --- | --- |
| SEC-01 | Isolated sandboxed renderers, permission denial, navigation/IPC restrictions and package fuses/CSP. Build the actual installer and inspect fuses/ASAR and denied navigation/permissions on a clean Windows profile. Package-time configuration is not a packaged acceptance result. |
| SEC-02 / SEC-03 / SEC-04 | Named validated IPC, loopback authenticated sidecar, parameterized SQL and managed-path/link checks. Run the TS/Python suites, including protocol/traversal/auth tests. Bad payloads and untrusted frames must be rejected; tokens must stay out of argv/URLs. |
| SEC-05 / SEC-06 | Shape-only rotated app logs, numeric opt-in diagnostics and safeStorage credentials. Make a test recording containing a distinctive harmless canary phrase, trigger a visible error and scan app logs; raw phrase/key/error arguments must not appear. Check credential removal/restart. Existing numeric diagnostic files and external provider retention have separate lifetimes. |
| SEC-07 | EFS only; see the explicit architecture gap above. Test supported Windows/NTFS in a disposable profile, back up the EFS certificate, request encryption in Tools, tray Quit/restart, and verify current-file status. An unsupported system must report failure and retain readable files; never assume exported copies are encrypted. |
| SEC-08 | Normal spool close and managed deletion cover known queue audio; Delete audio also clears managed raw snapshots. Force an interruption in a disposable recording, recover it and inspect residue. Comprehensive crash/startup temporary-file acceptance remains open; recoverable audio is not blindly removed. |
| SEC-09 | Run the inventories/scan below and review dependency/model licenses and vulnerabilities. Missing/ambiguous licenses require review. Inventory output is not a vulnerability audit or formal SPDX SBOM. |
| SEC-10 | Settings shows version; manual update/unsigned packaging policy is in `release-policy.md`. Validate clean install/update/portable/uninstall before distributing. |
| SEC-11 | Provider allowlists, credential protection, HTTPS/no redirects for cloud calls and fixed Salesforce instance paths. Run network tests and verify denied URLs increase the blocked counter; local Ollama/mock CRM intentionally use loopback HTTP. |
| SEC-12 | Use `privacy-review-checklist.md` for external review. This cannot be completed by software tests. |
| ERR-01 | Shared 12-case failure reference/recovery catalogue now drives primary session and Library notices. Force permissions, missing mic/system, absent model, engine exit, storage failure, hotkey conflict, network loss, notes failure, backlog, interruption and export failure in a disposable environment. Check plain wording/recovery action and data preservation. Not every subsystem uses the same notice yet; complete forced-fault acceptance is still pending. |
| ERR-02 | Capture watchdog samples every 250 ms and detects missing frames after 2.5 s; sidecar heartbeat is 1 s with a 1.5 s default request timeout. Kill/stall workers and verify unhealthy UI/tray promptly; mute, normal silence and paused capture must not be reported as failed. These nominal intervals are not proof of a universal three-second bound under OS/event-loop stalls. |
| ERR-03 | Force-close a disposable recording, restart and recover from Library. Verify committed text, repaired WAV, warnings for uncommitted/missing data and explicit notes retry. Do not force-kill your important recording. |

Inventory/scan commands, run by you:

```powershell
node scripts/inventory-dependencies.cjs
.\.venv\Scripts\python.exe scripts/inventory-python.py
pnpm audit
node scripts/scan-secrets.cjs
node scripts/scan-secrets.cjs --logs "$env:APPDATA\vinxa-desktop\logs"
```

Review `release/dependency-review/`. Also review separately installed diarization
packages, bundled binaries, fonts and model licenses. A basic pattern scan can
miss secrets or flag fixtures; it never establishes that a repository is clean.

## Meeting detection, encryption and Salesforce

Meeting detection is opt-in in Tools. Test a real Zoom/Teams call and a browser
Meet/Teams/Zoom call with visible accessible Leave/Hang-up and microphone
buttons. An idle browser meeting page should not trigger. Expect a notification
after polling, not automatic capture; clicking opens consent. Accessible English
controls and window titles are heuristics: localized/inaccessible/background UI
can be missed, and this is not authoritative call-state integration.

Windows EFS is unchanged in architecture; test it as described above. No profile
conversion was performed by this implementation task.

For Salesforce, ask your administrator to supply an API-enabled sandbox and:

1. An HTTPS `*.my.salesforce.com` instance and supported API version.
2. A writable object, for example custom `Vinxa_Meeting__c`.
3. Writable unique Text External ID of at least 64 characters, for example
   `Vinxa_Key__c`; writable parent lookup, for example `Account__c`; and a large
   writable text/long-text content field, for example `Notes__c`.
4. An API access token with the required object/field permissions. Enter it only
   in Vinxa's masked secure dialog. There is no OAuth refresh flow; expired tokens
   require reconnecting. The example fields are not built-in Salesforce fields.

Tools → Salesforce CRM: set the mapping, securely enter token, verify. Generate
and review a disposable meeting's completed notes, select it in Tools, enter its
15/18-character Salesforce parent record ID, acknowledge sharing, then review the
native destination confirmation. Only title/decisions/actions go out, not audio
or the transcript. Check the linked CRM record and delivery status. Send again:
the stable meeting/parent external-ID URL should update that record. Test cancel,
expired token, inaccessible parent and wrong field permissions; notes must remain.
No organization/credentials were provided, so real delivery is unverified.

## Diarization: independent check

### Local

At inspection, `%LOCALAPPDATA%\Vinxa\diarization\runtime.json` was missing.
Local speaker identity cannot be called functional on this laptop until setup and
inference pass. Source labels (You/Remote) do not prove diarization.

Quit Vinxa and run the existing opt-in setup yourself (installs isolated runtime
packages and downloads verified speaker/VAD models):

```powershell
.\.venv\Scripts\python.exe scripts/setup-diarization.py
```

Restart, then check Settings → Local diarization says Configured. That only
verifies configured files, not inference. Optional public-asset replay checks:

```powershell
.\.venv\Scripts\python.exe scripts/prepare-diarization-benchmarks.py
$env:RUN_DIARIZATION_SMOKE = '1'
pnpm exec vitest run src/main/diarization/worker.integration.test.ts
Remove-Item Env:RUN_DIARIZATION_SMOKE -ErrorAction SilentlyContinue
```

The preparation command downloads several public benchmark assets/models and
requires the existing numpy/soundfile dependencies. It sends no meeting audio.
The replay test uses short repeated samples; its report is not independent DER,
Hinglish, echo or overlap certification.

Next run a real meeting with three **different people** speaking A → B → A → C
through meeting/system audio, several seconds per turn, with headphones. Check
returning voices retain their identity. Repeat with microphone mode Shared for
multiple people in the room; Personal intentionally treats mic speech as You.
Test overlap: conservative Unknown is preferable to a fabricated identity.
Rename/correct a speaker, run Small and speaker refinement, restart and export:
reviewed labels should survive. Undo must restore the previous labels without
changing words or audio. Setup absence must leave recording/transcription usable.

### Deepgram

Streaming is configured with `diarize_model=v1`. The provider emits word speaker
indices, which Vinxa scopes to source and connection. Missing speaker fields now
produce a warning/Unknown instead of an invented identity. Cloud speaker evidence
and manual time corrections are preserved during local post-processing.

Use Online mode with a working key. Run the same three-person returning-voice
sequence through system audio, verify distinct numbered speakers, then Pause /
Resume and mute/unmute. A fresh stream can assign new IDs: cross-reconnect or
mic-to-system real-person matching is not guaranteed. Personal microphone remains
one identity; Shared mode enables attribution for multiple mic speakers. Finish,
review refinement, rename/correct labels, restart and export. Do not test distinct
people by pitching one person's voice. Real provider quality/three-speaker
acceptance has not been run by the assistant.

Official contract: https://developers.deepgram.com/docs/diarization

## Fallback and end-to-end demo

1. In Transcription choose Online, configure Deepgram and consent to selected
   audio sharing. Keep multilingual Base installed before testing fallback.
2. Record real mic/system speech; mute Vinxa mic, Pause/Resume, bookmark speech
   and silence. Verify source meters and saved audio.
3. Disconnect the internet. Expect a visible cloud-to-local Base warning and
   warm-up, with no false live-latency guarantee. Capture WAVs remain durable;
   only a bounded recent buffer feeds live fallback, so caption gaps are possible.
   Restoring internet does not switch this recording back mid-session.
4. Stop. If Small is installed and eligible, refinement queues. Warnings require
   review/apply or Use live transcript; no silent replacement. Notes progress is
   inline, while initial whole-module loads use the full-screen ring.
5. With Ollama running and a tested/saved local model, verify Summary, Notes,
   Decisions and Actions against actual words. Rejected proposals must not become
   approved decisions. Export Markdown/PDF and reopen Library after restart.
6. Stop Ollama and regenerate: previous notes/text must remain with a clear retry
   state. Restart Ollama, test/save configuration and retry. Notes never silently
   switch provider. A cloud speech fallback is separate from notes-provider policy.
7. Complete the deletion/cancel tests above on the disposable meeting.

## Soak runs

In a fresh PowerShell window, launch real capture with numeric telemetry:

```powershell
$env:VINXA_SOAK_MINUTES = '20'
pnpm dev
```

Start a real recording promptly; telemetry includes time before capture, and at
least 90% of samples must be actively recording. Keep speech/known reference
audio and both sources active for the requested period. After the duration notice,
Stop, wait for saving and Quit from tray. Locate the newest `soak-*.jsonl` under
`$env:APPDATA\vinxa-desktop\logs` and run:

```powershell
$soakReport = Get-ChildItem -LiteralPath "$env:APPDATA\vinxa-desktop\logs" -Filter 'soak-*.jsonl' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
node scripts/report-soak.cjs "$($soakReport.FullName)"
Remove-Item Env:VINXA_SOAK_MINUTES -ErrorAction SilentlyContinue
```

Repeat with `120` minutes after the short run passes. Numeric checks cover sample
coverage, readiness, counted gaps and main-process RSS growth, not all Python/native
memory, first-word display latency or accuracy. Review saved audio/transcripts and
Task Manager alongside the report. Preserve failed/incomplete reports.

## Disposable development profile

For destructive data checks, fully Quit the ordinary instance, then:

```powershell
$env:VINXA_SMOKE_USER_DATA = Join-Path $env:TEMP ('vinxa-acceptance-' + [guid]::NewGuid())
pnpm dev
```

Use real capture, not Demo, and create expendable recordings in this new profile.
Quit afterward and remove only the environment override:

```powershell
Remove-Item Env:VINXA_SMOKE_USER_DATA -ErrorAction SilentlyContinue
```

This test override intentionally disables automatic onboarding offers and power
hooks. Open Help's wizard manually; run sleep/battery acceptance separately in
the normal profile after exporting important meetings. Model caches remain shared.
