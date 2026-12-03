# Main integration and dependency remediation — 4 December 2026

Integrated `origin/main` at `1e66f0d` with `suvir` at `8941e24`. Conflicts were
resolved by retaining both branches' features. No branch history was discarded.

## Integration

- Kept main's redesigned meeting workspace, audio playback/import, participants,
  selectable enhanced transcript, sourced Ask history and live settings manager.
- Retained transcription/AI/Help sidebar pages, loading/progress UI, Base fallback,
  Salesforce controls, diagnostics, retention, reset and processing cancellation.
- Migration 15 reconciles both version-10 schemas. Existing main and suvir
  databases retain their data and gain the other branch's missing tables.
  Regression checks cover the suvir progress schema and main's upgrade path.
- Live Online-mode changes retain the window needed for local Base fallback.
  Cloud microphone epoch filtering and late-event/fallback guards are combined.
- Custom recording folders and profile inference queues share deletion/reset
  handling. Deletion removes applicable managed and legacy migration backups and
  scoped/evidence-bearing Ask history. Storage totals include known custom audio.
  Reset validates known managed paths before removing data; unrelated files in a
  custom root remain. EFS disclosure makes clear that custom folders need their
  own protection.
- Restored persisted recording consent receipts: main's empty save callback was
  caught by the UI smoke test. Smoke scripts now use the new layout's visible
  Rename/Manage speakers controls and persistent transcript pane.

## Dependency vulnerabilities

The initial GitHub API read returned 20 open Dependabot alerts in
`pnpm-lock.yaml`; the local npm audit also reported affected versions. All
affected packages were transitive build dependencies. Explicit patched
resolutions in `pnpm-workspace.yaml`, with a regenerated lockfile, are:

| Package | Selected version | Advisory reference |
| --- | --- | --- |
| cross-spawn | 7.1.0 | [Windows batch command injection](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) |
| minimatch | 11.0.8 | [Literal escaping issue](https://github.com/advisories/GHSA-c859-jr93-m5j4), [glob amplification](https://github.com/advisories/GHSA-g3hv-75wg-m249) |
| tar | 8.1.1 | [Archive reservation resource exhaustion; minimum patch 8.0.2](https://github.com/advisories/GHSA-7c32-79xj-j3jp) and the other tar alerts returned by GitHub |

`pnpm install` completed, including the Electron native dependency rebuild.
The final `pnpm audit --json` returned zero info/low/moderate/high/critical
advisories. GitHub's alert state is checked again after pushing main; alerts are
not dismissed to suppress warnings. A clean advisory scan is not a guarantee
that all application code or Python/model dependencies are vulnerability-free.

## Executed validation

| Check | Result |
| --- | --- |
| TypeScript checking | Passed |
| Full JavaScript suite after integration | 551 passed; 4 opt-in tests skipped; 88 files passed, 3 skipped |
| Focused migration/cloud/notes/startup checks | 80 passed |
| Python sidecar/harness suite | 336 passed |
| Production build | Main, preload, renderer and capture bundles passed |
| `pnpm audio:build` | Native helper compiled and reported protocol/version |
| Main UI smoke | Passed eight-page navigation, consent receipt, pause/resume, overlay/window/tray controls and clean renderer |
| Phase 3 smoke | Passed real workspace IPC, SQLite restart, edits, WAVs and unavailable-provider preservation |
| Meeting workspace smoke | Passed audio playback/seek, fixed layout at 1280×800 and 853×480, independent pane scrolling and five tabs |
| Workspace smoke | Passed participant validation, active transcript search, sourced Ask navigation/history and restart persistence |
| Phase 4 smoke | Passed search/citations, Markdown/PDF, network interception, deletion/recovery and residue checks |
| Packaging dependency compatibility | Windows unpacked Electron Builder check passed, including ASAR/fuses and patched transitive dependencies |

The unpacked packaging check is a development artifact, not a complete release:
packaged speech/diarization bundles were not built and were absent. It does not
replace `pnpm package:win`, signing, installed-runtime or clean-Windows acceptance.
No real meeting audio was captured or sent to Deepgram/Salesforce. UI recordings
and enhanced text were synthetic fixtures; physical capture, model accuracy and
speaker quality remain separate acceptance checks.

Local audit/build/test logs are retained under
`release/main-integration-2026-12-04/`. Feature limitations documented in the
selected-roadmap guide (including SQLCipher/AES architecture and external review)
remain applicable.
