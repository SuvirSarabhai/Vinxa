# Tools redesign — December 4, 2026

Implemented in the existing Electron renderer using the prompt and all three PNGs
from `D:/Downloads/Vinxa_Tools_Redesign/`. The requested
`design-reference/tools/` directory was absent, so the supplied download was read
directly. The images guided layout; their illustrative data and unsupported
actions were not implemented as product behavior.

## Changes

- `src/renderer/src/Phase5.tsx`: Audio import, Bookmarks and Integrations tabs,
  with arrow/Home/End navigation, linked tab panels, and retained form state.
  Removed Mock CRM and Remote speaker clustering from this interface.
- `src/renderer/src/ui/ToolsShared.tsx` and `BookmarksTool.tsx`: shared headings,
  real meeting selection and detail loading, live-recording guards, bookmark
  navigation/removal, and distinct empty states. Ctrl+Alt+B is the existing
  reserved bookmark shortcut; registration failures remain visible.
- `src/renderer/src/ui/AudioToTranscript.tsx`: native file browse, selected-file
  details, change/remove, disabled generation until selection, mode/model
  disclosure and Speech settings link. Existing progress, cancellation, exports,
  saving and passage navigation are retained. Poll responses cannot overwrite
  newer file commands.
- `src/renderer/src/ui/SalesforceSettings.tsx`: responsive required-field grid,
  real configuration state, secure token action, consent and native review flow,
  and Salesforce delivery history. Drafts persist across tab switches. Consent
  resets when the destination or configuration changes.
- `src/renderer/src/tools.css`, `main.tsx`, `ui/Icon.tsx`: scoped aqua/white
  styling, consistent controls, spacing, focus treatment, dark theme and icons.
  `Phase2.tsx` passes the existing recording snapshot to the Tools component.
- `src/renderer/src/workspace.css`: library palette now inherits Vinxa's root
  aqua, ink, muted, border and selected-surface colors. This follow-up changes
  library colors only; its existing layout and behavior are retained.

Backend logic, IPC contracts, stored data, local-first behavior, credential
storage and network consent controls were not changed by this Tools redesign.
The checkout also contains earlier meeting-workspace work and concurrent settings
changes; those are separate from this change list.

## Reference adaptations

- Browse uses the existing safe native file picker; drag-and-drop was not added.
- Existing “Enter token securely and verify mapping” and disconnect actions are
  retained instead of unsupported mockup “Test connection”/“Save integration”
  buttons. The existing API version default remains v61.0.
- Only the active tab is visible and accessible. Previously visited panels stay
  mounted but hidden so file state and form drafts survive switching.
- Mock CRM and clustering backend APIs and saved data remain intact. The
  Salesforce history view excludes local mock CRM rows.

## Verification

- `pnpm test`: 91 files passed, 3 skipped; 563 tests passed, 4 skipped.
- `pnpm typecheck`: passed.
- `pnpm build`: passed for main, preload and renderer.
- `node scripts/smoke-tools.cjs`: passed with real Electron/SQLite and native WAV
  validation, accessible tab keyboard navigation, retained drafts, bookmark
  navigation/removal, required mapping, consent reset and native send cancellation.
  No renderer errors; no horizontal overflow at 900, 1366 and 1920 pixels.
  Light and dark screenshots were inspected. Salesforce configuration/history
  were seeded fixtures; the test cancelled before token decryption or networking.
- `pnpm smoke:ui`: passed, including app navigation, recording controls, overlay,
  settings, consent, shutdown, and no renderer exceptions or HTTP/CDN/font requests.
- `pnpm smoke:phase3`: passed, including the real meeting library, title/speaker/
  action edits, SQLite restart, separate WAVs, pending notes and local settings.
- `git diff --check`: passed.
- No lint command is defined in the repository.

`node scripts/smoke-audio-import.cjs` was attempted but failed because its required
local `tiny.en` model is missing. No model was downloaded. The passing unit suite
covers validation, local worker orchestration, cancellation, exports and explicit
save; actual model transcription remains unverified in this environment.
No live Salesforce credentials or external delivery were used for verification.

New checks are in `src/renderer/src/ui/tools-render.test.ts` and
`scripts/smoke-tools.cjs`. Electron evidence is in `release/tools-ui/report.json`
and screenshots in that directory. Full unit results are in
`release/tools-test-results.txt`.
