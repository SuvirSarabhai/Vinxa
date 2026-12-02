# Base live, small after Stop

New local recordings default to multilingual **base** for live captions and
**small** for post-recording refinement. Tools → Speech configuration contains
“Use base live and small after Stop”. Existing saved speech settings without
this field also enable it; existing completed meetings are not reprocessed.
Language and hotwords are captured from the active engine when recording begins,
so editing settings afterward cannot change a queued meeting's language hints.
Save and fully Quit/reopen to change this mode or speech settings.

When enabled, base and live beam 1 take precedence over the single-model choice
and model/beam environment overrides. Active speech settings show what is used.
Turn the checkbox off to restore single-model behavior. No models are downloaded
by the application. Both base and small must be in the local cache or packaged
runtime. A missing base prevents live startup; a missing small leaves the saved
live transcript available with a refinement error and retry/fallback controls.

## Lifecycle

1. Base captures live captions; final live text and separate mic/system WAVs are
   saved as before. Stop finishes durable saving before background work starts.
   The caption worker keeps at most one waiting snapshot per source, bounded to
   the latest six seconds, plus its current inference. It does not spill a
   historical final-transcript FIFO to disk in two-model mode. Under overload,
   live coverage can be incomplete; a notice says that small will process the
   separately saved audio. The complete WAV remains the refinement input.
2. Library displays pending/running refinement. Export is available using the
   current saved live text. The overlay continues showing the live session;
   follow post-recording results in Library.
3. A separate offline Python worker uses small CPU INT8, four threads, beam 1,
   original audio offsets and six-second cores with overlap context. Mic and
   system are processed sequentially. The idle base process remains warm, but
   small and a new recording cannot infer concurrently through this workflow.
4. Timestamp validation, confidence filtering, missing-source checks, unexpected
   scripts, repetition and a conservative omission check can flag results. A
   flagged/failed result never replaces the live transcript or starts notes.
   Library offers **Retry refinement** or **Use live transcript for notes**.
   These checks are not an accuracy score: unflagged text still needs review.
5. Successful refinement atomically replaces the active saved transcript. Search
   updates in the same transaction. Notes then use those refined segment IDs and
   timestamps; subsequent exports use refined text. Title, source display names,
   audio and timestamp bookmarks remain. Derived speaker clusters are cleared
   with replaced segments; run clustering afterward if needed.
6. Starting another recording aborts refinement and waits for its worker to
   exit before capture starts. Queued work resumes after recording. Refinement
   restarts from the beginning, not from a partial window checkpoint. Quit
   similarly cancels background work; reopening retries interrupted jobs.

Stop/Pause allows five seconds for outstanding two-stage captions before
deferring remaining work to refinement. Stop still waits for any running native
call to exit before acknowledging completion; a Python task cancellation cannot
kill native inference. The desktop lifecycle request allows sixty seconds in
two-stage mode. An actually stuck runtime can still fail and require Library
recovery. Single-model mode retains its historical final queue and thirty-second
finalization deadline, with a specific finalization error on timeout.
Unfinished provisional rows are removed from the overlay at Stop; only received
final text is persisted. Choosing live fallback after overload can therefore
produce incomplete notes: review against audio before relying on them.

Background refinement and notes are serialized across meetings. A completed
refinement is reused when notes are retried. Choosing live fallback is explicit
and terminal for that meeting; its notes use live text. Refinement does not
replace a transcript already referenced by saved notes. Recovery of an
interrupted recording retains its original pending refinement plan.

`meeting_refinements` in `meetings.sqlite3` stores the captured configuration,
state/message, original live transcript and validated candidate report. It is
deleted with the meeting, including when deletion is interrupted. Raw transcript
IDs change on successful refinement; the original IDs remain in the backup.
No separate WAV copies are created. Each automatic source is currently limited
to one hour and the worker to 30 minutes; unsupported/failed jobs preserve live
text and offer fallback. Windows packaging now bundles cached base and small
alongside any explicitly selected additional model, increasing installer size.

## Checks to run

The agent has not executed tests, builds or model inference for this change.
From the repository in PowerShell, with Vinxa fully quit:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm dev
```

Stop on a failure and share its output. No installer rebuild is needed for
`pnpm dev`. Existing installed executables require repackaging later.

1. Confirm Tools → Active speech settings shows base, your language/hotwords,
   and two-model mode. Record English/Hindi speech with names, numbers and
   negations using both audio sources as appropriate.
2. Stop and open Library. Confirm live text/export is available during refinement,
   refinement finishes before notes, and notes citations open refined passages.
3. If a review warning occurs, confirm the original live text remains. Test Retry
   refinement; then test Use live transcript on a separate failed meeting.
4. Start another recording during refinement. Confirm it pauses, base captures
   normally, and pending work resumes after Stop. Quit during refinement and
   reopen to check recovery. Cancel refinement from Library on another meeting.
5. Verify speaker display names/bookmarks survive, refined text is searchable,
   and deleting the meeting removes refinement metadata as well as saved audio.

Measure first word appearance separately: this architecture does not prove the
three-second live latency target or that small is more accurate on this laptop.
Use the separate trial for beam comparisons and audio-reference quality review.
