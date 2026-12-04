# Local accounts and assignments demo

Run `pnpm build`, then `pnpm dev` (or restart the development app). This change does not replace an already installed packaged executable.

1. Open Actions or Teams. Create your own account first; the first account becomes the manager.
2. Sign out and create Navra's account. Subsequent accounts are members of the one shared local demo team.
3. Sign back in as manager before starting a recording. Say “Navra will have to complete the integration by September.” Final transcript sentences matching supported phrases appear under Actions → Live suggestions. The header shows the suggestion count on other screens.
4. Review the suggested task, select Navra's account, and confirm. The task records the signed-in manager as its assigner. This is confirmation attribution, not automatic identification of the speaker's managerial role.
5. Stop recording before switching accounts. Sign in as Navra to see the assignment notification and change the task to Completed.
6. Sign in as manager to see the completion and notification. Accounts, tasks, reviewed suggestions and notification read states survive restarts. Sign-in sessions do not.

For a microphone-free demonstration, expand “Try without recording or import a saved meeting” and extract the supplied typed example. Saved meeting import uses generated action items when available, otherwise the phrase extractor on the saved transcript.

## Scope

- Data is stored in `local-team-demo.sqlite3` under Electron's user-data directory, separately from meeting storage.
- Passwords use salted scrypt hashes. IPC is restricted to the main workspace frame. Managers assign work; members can update only their own tasks.
- One local team, no external backend, email verification, invitations, password recovery, email/push delivery, or cross-device synchronization.
- Accounts govern the task demo only. Existing meeting recordings/library are shared by this Windows profile, not isolated per account. Local task copies are independent of meeting deletion.
- Live extraction is a conservative English phrase-rule demo, not an LLM. It recognizes “Name will / will have to / needs to / has to / must … [by deadline]” in an individual finalized sentence. Split sentences, complex phrasing and recognition errors can be missed; ambiguous suggestions need manual review. Dates are retained as stated. Use the configured AI notes workflow for broader post-meeting extraction.
- Typed example suggestions are explicitly labelled as samples. Nothing is assigned automatically. Register a member account before assigning to that person.

## Verification

`pnpm typecheck`

`pnpm exec vitest run src/main/local-team-store.test.ts src/main/local-team.test.ts`

`pnpm build`

`node scripts/smoke-local-team.cjs`

The desktop smoke uses a temporary isolated profile and checks account creation, switching, assignment, member completion, notifications and restart persistence. Screenshots are saved under `release/local-team-smoke`. It does not capture physical audio.
