# Base live, small after Stop

## Manual refinement and warning review

In Library, a completed meeting without generated notes can use **Refine saved
audio with small**, including while the app runs in Online mode. Small must be
cached, but the local live speech engine and Ollama are not required. Online
recordings are not automatically replaced with local Small output: a good cloud
transcript may be more accurate. Offline automatic refinement requires the
two-model checkbox to be enabled before recording.

If Small completes with quality warnings, the source transcript remains intact.
The Library now exposes **Compare original and refined text** and the warnings.
Review the candidate against the audio, check the acknowledgement, then choose
**Apply reviewed refinement**. This applies the existing result without another
inference run; it also works for older saved warning results. Timestamp,
missing-source and severe-omission checks still block invalid replacements.
Changed transcripts or speaker labels require a new refinement run. Existing
notes prevent replacement because their citations reference the current text.

Refined text appears in Library and future exports; the old live overlay does
not replay it. Original live text remains in the local refinement record. Local
notes run afterward when Ollama is available; its absence does not block Small.

Run `pnpm typecheck`, `pnpm test`, `pnpm build`, then `pnpm dev`. Test one old
warning result and one new manual refinement in Online mode. Confirm review
acceptance updates Library/export, leaves the original on disk, and does not
require Ollama. Keep a known good Deepgram transcript unless the candidate is
better. Starting a new recording should cancel active inference and queue it
for continuation afterward.

## Automatic offline workflow

New local recordings default to multilingual **base** for live captions and
**small** for post-recording refinement. Tools → Speech configuration contains
“Use base live and small after Stop”. Existing saved speech settings without
this field also enable it; existing completed meetings are not reprocessed.
Language and hotwords are captured from the active engine when recording begins,
so editing settings afterward cannot change a queued meeting's language hints.
Save and fully Quit/reopen to change this mode or speech settings.

Startup warms the encoder, language detection and decoder using synthetic input.
Two-model live captions no longer run word alignment. English/Hindi mode warms
both decoder prompts. VAD is exercised and reset, then reused across warm sessions.
During cold preparation, consenting to recording starts durable audio capture;
live captions attach once speech is ready. Only two seconds per source are kept
for live catch-up. Older audio is explicitly deferred to small after Stop.
After consent the status says Starting until devices have started; speak only
after it says Recording. Engine readiness is separate from capture readiness.
The recording timeline still includes device-start delay for honest alignment
with saved audio; audio spoken before capture starts cannot be recovered.

Automatic background work waits for live engine preparation to settle and chooses the newest
eligible saved meeting first. It checks every five seconds, respecting provider
retry backoff. Small reports preparation and completed/total window counts in
Library. A new recording cancels refinement; completed decoder windows are
checkpointed in SQLite and reused after restart when audio/configuration match.
VAD preparation is repeated. Speaker evidence and validated notes requests are
also checkpointed; cancellation cannot commit a partly refined transcript.

When enabled, base and live beam 1 take precedence over the single-model choice
and model/beam environment overrides. Active speech settings show what is used.
Turn the checkbox off to restore single-model behavior. No models are downloaded
by the application. Both base and small must be in the local cache or packaged
runtime. A missing base prevents live startup; a missing small leaves the saved
live transcript available with a refinement error and retry/fallback controls.

## Lifecycle

1. Base captures live captions; final live text and separate mic/system WAVs are
   saved as before. Stop finishes durable saving before background work starts.
   The caption worker decodes non-overlapping approximately one-second chunks,
   with capture-bound timestamps rather than word alignment. It keeps two
   waiting chunks per source and one shared inference. At three seconds of
   backlog it uses two-second chunks. Waiting adjacent chunks can coalesce up to
   four seconds before capacity is discarded. At eight seconds it defers stale
   jobs, but does not suspend the whole system lane. Exact skipped spans
   are reported in notices and numeric logs. Audio saving continues independently.
   These thresholds control degradation; they do not prove a latency target.
   Small still receives the complete saved WAVs.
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
