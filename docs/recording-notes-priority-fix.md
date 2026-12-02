# Recording priority over notes

1 December 2026. Implementation and regression tests written; the agent did not
run build/tests or contact a model provider, per the user's instruction.

The previous start guard rejected every new recording while any notes generation
was active. An automatic pending-notes retry could therefore prevent capture for
the full model timeout, producing a backend-start error after consent.

Starting now reserves recording priority before opening capture. It cancels
Vinxa's active notes HTTP requests, waits for their local jobs to settle and
retains saved notes/transcript. Interrupted generation becomes pending. Retry
budget is reset for this deliberate interruption. No partial/late response is
stored after cancellation, and notes do not start while the reservation exists.

Stop releases the reservation after persistent recording finalization; the
automatic queue then retries pending generation from its beginning, not from an
LLM token checkpoint. Capture startup failure also releases the reservation.
Export, deletion, recovery or clustering locks still protect conflicting work.
Cancellation is delivered to the provider connection; actual external-server
wind-down is provider-dependent and has not been measured here.

User-run checks after quitting the old app from the tray:

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm dev
```

Record and Stop a short first meeting. While its notes show Generating, start a
second recording and confirm consent. The older meeting should show pending
notes, the new recording should start, and its live transcript should continue.
After Stop, pending notes should retry. Confirm old saved notes are retained
during interrupted regeneration and export still works. Also verify a microphone
startup failure does not leave notes permanently suspended. Real Ollama request
cancellation and recording acceptance still need this manual check.
