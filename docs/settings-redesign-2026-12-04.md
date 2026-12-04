# Settings redesign

The sidebar now contains Home, Meetings, Ask Vinxa, Tools, Settings and Help. Transcription and AI provider configuration live inside Settings instead of separate sidebar destinations. Existing Help links open the relevant Settings tab.

## Settings categories

- **General:** keyboard shortcuts, Vinxa microphone mute, overlay opacity and visibility, appearance, recording folder and meeting detection hints. Detection offers the consent flow; it does not start recording automatically.
- **Transcription:** online/offline selection, Deepgram credentials, installed local model choices, two-stage transcription, language, hotwords and refinement. Advanced VAD/runtime settings are collapsed.
- **AI & Notes:** provider, model, secure credential entry, connection testing and notes preferences. Advanced generation limits are collapsed.
- **Storage & Privacy:** storage usage, retention preview, optional Windows EFS, service/privacy status and a collapsed reset section at the end.

Cards use consistent spacing and responsive layouts. Tabs support arrow keys, Home and End. Switching tabs retains unfinished edits while Settings remains open. Saved credentials are represented by their configured status; saved values are never populated into renderer inputs. Deepgram replacement starts with an empty password field, while AI provider credentials retain the existing native secure-entry dialog.

Diagnostics and recovery tools now live in Help. Active recording controls remain on Home and the overlay. Existing backend apply, consent, encryption and deletion safeguards remain in place.

## Verification

- `pnpm typecheck` and `pnpm build`: passed.
- `pnpm test`: 551 passed, 4 skipped.
- `node scripts/smoke-settings.cjs`: passed navigation, retained drafts, shortcut persistence, meeting hint toggle, hidden credentials, installed-model availability, collapsed advanced/destructive sections, keyboard navigation, Help links and overflow checks at 900/1280 pixels.
- `node scripts/smoke-ui.cjs`: passed consent, five Pause/Resume cycles, transcript replacement, overlay controls, shortcuts, tray and single-instance checks.
- `node scripts/smoke-phase3.cjs`: passed Library edits, SQLite persistence, saved audio fixtures and notes settings.
- `node scripts/smoke-phase4.cjs`: passed search, Markdown/PDF exports, network blocking, recovery and confirmed deletion.
- AI provider smoke with `VINXA_SMOKE_IN_PROCESS_HTTP=1`: passed native masked credential entry, secure storage and provider configuration/generation workflows using synthetic transports.

These checks do not establish microphone hardware accuracy, real cloud provider availability or meeting detection coverage for every meeting application. Settings changes are local and have not been committed or pushed.

## Manual check

Run `pnpm dev`. Open Settings and visit all four tabs. Toggle meeting detection in General, save a transcription preference, test the selected notes provider, and check Help diagnostics. Use a real short recording to confirm your chosen devices and provider credentials in your environment.
