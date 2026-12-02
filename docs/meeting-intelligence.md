# Meeting intelligence and Ask Vinxa

This implements the workflows in section 3.4 of the supplied improvement
roadmap. Scope is INT-01 through INT-08 and ASK-01 through ASK-04. The document's
event schedule, organiser-contact instructions and other register sections are
not part of this implementation.

| Roadmap item | Implementation and acceptance status |
| --- | --- |
| INT-01 | Topic minutes and six meeting tabs implemented. |
| INT-02 | Title, summary, topics, decisions and action editing persist; search/export update; provenance is stored per section. |
| INT-03 | Section/all regeneration, preservation of edits, explicit replacement confirmation and persisted undo implemented. |
| INT-04 | Plain-text/Markdown copy and Markdown/PDF exports implemented and checked in Electron. |
| INT-05 | Generated bullet, decision, action and summary citations are validated and navigate to saved transcript segments. |
| INT-06 | Review timestamp, library badge and review-status filter implemented. |
| INT-07 | English/Hindi/original language setting and name/quote-preservation prompt rules implemented; real Hinglish quality unverified. |
| INT-08 | Five-meeting annotated evaluator and synthetic scoring regressions implemented; real annotated report pending. |
| ASK-01 | GFM rendering, blocked HTML/images, confirmed links, copy and an animated generation indicator implemented. Output is buffered for validation. |
| ASK-02 | Structured meeting/speaker/time/segment citations and exact navigation implemented. |
| ASK-03 | FTS retrieval across one/all meetings, last-three-turn context and explicit not-found implemented; model not-found acceptance rate unverified. |
| ASK-04 | Untrusted-data delimiters, no tools/URL fetching, strict output/citation validation and injection regression tests implemented. |

## Using the features

Open Library and select a saved meeting. The six detail tabs are Summary,
Notes, Transcript, Decisions, Actions and Bookmarks. Notes are minutes grouped
by topic, with bullets separate from the summary. Existing meetings retain
their original content; generate notes to add topic sections.

Use Edit on a section to change its text. Actions include task, owner and due
date. Dates can retain an explicitly spoken value such as Friday or use an
ISO date. New user-authored items can have no evidence; existing citations are
preserved unless changed. Generated bullets must cite existing segments in
the same meeting. Clicking a citation opens and highlights the exact segment.
Title changes and edited intelligence update search immediately.

Regenerate a section or choose Regenerate all notes. Edited sections are
preserved by default. Selecting Replace edited text causes a native
confirmation before replacement. A cancelled confirmation leaves the content
unchanged. Undo notes change restores the previous content, citations and
provenance, including after restarting. The last ten intelligence versions
are retained locally and removed when the meeting is deleted.

Copy notes produces plain text; Copy Markdown and the intelligence portion
of Markdown export use the same formatter. PDF includes the same summary,
topics, decisions and actions. Mark as reviewed records a timestamp; the
library can filter reviewed and unreviewed meetings. Changing content or
action completion clears the review timestamp.

Settings includes English, Hindi and Original meeting language for notes.
English is the default, including for Hinglish. Prompts preserve names,
technical terms and quoted phrases as spoken. These are generation rules;
actual language quality still needs evaluation with a configured model.

Tools contains Ask Vinxa. Select all saved meetings or a particular meeting,
ask a question, and use follow-ups. The last three turns are sent for context.
Only retrieved transcript evidence can support an answer. Structured
citations contain the real meeting, speaker, segment and timestamp; clicking
one opens that exact passage. A missing answer produces an explicit not-found.
When the configured provider is unavailable, exact evidence is labelled as
excerpts rather than presented as a generated answer.

Ask uses the same provider and cloud consent as notes. Local Ollama remains
the default. Opted-in OpenAI receives the question, the last three turns and
retrieved text, never audio. Conversation history is held in the UI, cleared
when the scope changes, and is not persisted to the database.

## Rendering and trust boundaries

Ask uses react-markdown and remark-gfm for headings, lists, tables and code.
Raw HTML and images are disabled. HTTP/HTTPS links are inert buttons until
the user confirms the exact address in a native dialog. Other protocols and
URLs containing credentials are rejected. Model output never invokes tools,
fetches URLs, or opens external applications by itself.

Prompts delimit transcript, prior turns, titles and questions as untrusted
JSON data. Providers receive a structured output schema without tools.
Answers are validated before display: unknown references, unsupported fields,
and answered responses without citations are rejected. Not-found text is
canonicalized. Citation existence is checked again after generation, and
deleted meetings cannot remain answer evidence. Markdown active content is
removed server-side and blocked again by the renderer.

Generation is buffered until schema and citation checks pass. The UI shows
an animated progress indicator while waiting; it does not display unvalidated
token-by-token output. Injection regression tests verify structural, scope,
rendering and citation boundaries. Semantic resistance and not-found accuracy
must also be evaluated with each actual model; schema validation alone does
not prove factual correctness.

## Storage and compatibility

Migration 6 adds topic sections, section provenance/language, multiple
evidence links, bounded version history, title provenance and review
timestamps. Migration 4's primary evidence links remain populated so old
search navigation continues to work. Version 1 databases upgrade through the
existing transactional migration runner. Search indexes titles and topic
text, including edits. Deletion removes topic text, historical versions,
metadata, evidence and FTS records as well as existing meeting data.

Provenance and regeneration protection are section-based: editing any action
or decision protects the entire Actions or Decisions section. Select a
section with Replace edited text to replace that section deliberately.
Per-section regeneration currently generates a complete validated candidate
and commits only the requested section, preserving all other sections.

## Validation

Run:

```powershell
pnpm typecheck
pnpm exec vitest run --maxWorkers=2
pnpm build
pnpm smoke:intelligence
```

Validation on 30 November 2026: typecheck and production build passed;
299 tests passed with two optional real-sidecar tests skipped. The new
intelligence Electron smoke and the existing Phase 3 and Phase 4 Electron
smokes passed. Screenshots were inspected; evidence cards use the answer
panel width rather than the transcript timestamp column. These results use
fixtures/mock responses and do not establish live-model accuracy.

The Electron smoke uses an isolated temporary profile and a mock Ollama HTTP
service on 127.0.0.1:11434. Stop Ollama before running this particular mock
test; it fails if the port is occupied and never replaces a running service.
No microphone capture is started. It verifies editing, citation navigation,
review filtering, preservation/confirmation/undo, Windows clipboard,
Markdown/PDF export, safe Markdown, follow-up context and meeting scope.
Reports and screenshots are written to `release/intelligence-ui/`.

## Notes quality evaluation

INT-08's evaluator accepts at least five hand-annotated meetings and their
actual generated outputs:

```powershell
pnpm evaluate:intelligence annotations-and-results.json report.json
```

The input is an object with a `meetings` array. Each meeting has:

```json
{
  "id": "meeting-id",
  "transcript": [{
    "id": "segment-1", "meetingId": "meeting-id", "source": "mic",
    "speakerId": "you", "text": "Navya will send the plan.",
    "startMs": 0, "endMs": 1000, "isFinal": true
  }],
  "expected": {
    "decisions": [],
    "actions": [{
      "text": "Send the plan", "aliases": ["Send plan"],
      "owner": "Navya", "due": null, "sourceIds": ["segment-1"]
    }]
  },
  "actual": {
    "insights": {
      "summary": "The plan will be sent.", "decisions": [],
      "actionItems": [{
        "task": "Send plan", "owner": "Navya", "due": null, "status": "pending"
      }]
    },
    "sources": {"summary": "segment-1", "decisions": [], "actions": ["segment-1"]}
  }
}
```

Decision annotations use text, optional aliases and supporting sourceIds.
Actual source arrays follow the order of decisions/actions. The report gives
precision, recall, annotated citation correctness, and owner/date accuracy.
Claims match normalized annotation text or an explicitly annotated alias;
unannotated paraphrases need human review. Citation correctness requires an
annotated supporting segment, not merely an ID that exists.

The evaluator is regression-tested on five synthetic annotated meetings,
including deliberate false claims, missing actions, wrong owners and invalid
citations. This is not a real-meeting quality benchmark. No consented,
hand-annotated five-meeting set or running model was supplied, so INT-08's
real-meeting report and the Hinglish/not-found model acceptance targets remain
unverified. Do not use the synthetic test scores as product-quality claims.
