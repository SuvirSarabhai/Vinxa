# Audio source selection — 4 December 2026

## Current browser workflow: no extension or copy/paste

The browser flow below replaces the extension setup instructions in the historical
implementation notes that follow.

1. Select **One browser tab** in Vinxa recording setup.
2. Choose Chrome, Brave or Microsoft Edge and click **Open browser**.
3. Confirm consent and start recording in Vinxa. The browser page waits until then.
4. In that page click **Choose tab to record**, select the actual tab, enable
   **Share tab audio**, and confirm in the browser picker.
5. Keep the Vinxa browser page open. After Pause/Resume, choose the tab again.

Pairing is automatic using a single-use, expiring local handoff. The browser page
does not show or request connection text. It uses your normal browser profile;
joining through a separate Vinxa profile is unnecessary. Microphone capture stays
independent: disable or mute it for tab audio alone.

The browser describes its prompt as tab sharing. Vinxa accepts only a browser-tab
surface with audio, immediately discards the video track, and sends PCM audio.
Screens/windows and selections without shared tab audio are rejected. Starting a
new tab stream revokes the previous stream; Stop/Pause rejects stale packets.

Executed checks for this update: 34 focused tests plus four browser-launch tests,
TypeScript and production build, setup UI smoke, Electron persistence/restart
smoke, and actual browser-native capture in Chrome, Brave and Edge. The browser
tests used isolated profiles and two synthetic tones: the selected 440 Hz tab was
captured and the other 880 Hz tab was excluded. Audio continued after video was
discarded, and Stop released capture. A consistent pre-update database backup is
saved under release/tab-browser/profile-before-update.sqlite3.

Browser API reference:
https://developer.chrome.com/docs/web-platform/screen-sharing-controls/

## Historical extension implementation

Recording setup now defaults to **All system audio**, independent of meeting
discovery, active playback or a joined call. **Selected app** lists existing
Chrome, Brave, Edge, Zoom and Teams process trees, including idle browsers with
ordinary page titles. Calls are joined normally; setup no longer presents the
separate Vinxa-browser meeting-link workflow.

**One browser tab** uses the bundled Vinxa Tab Audio extension. Load the extension
once in the desired browser, copy the connection from Vinxa, start a consented
tab-mode recording, then invoke the extension on the chosen tab. See
[extension setup and usage](../browser-extension/README.md).

App-level browser capture can include multiple tabs/windows in the process tree.
The extension uses Chrome's tabCapture API and an offscreen document to isolate
one tab. Audio is downmixed/resampled to 16 kHz PCM and delivered to Vinxa over an
authenticated loopback HTTP connection. No microphone or video is captured by
the extension. Vinxa microphone capture remains an independent source.

The bridge only accepts audio during a consented tab-mode capture lifetime.
Pause/Stop revokes that lifetime before capture cleanup; stale packets are
rejected after resume. The extension stops tracks after rejection or its next
status poll. Resume requires invoking Record this tab again. Backlog is bounded;
transport failure stops the tab stream instead of accumulating audio indefinitely.
Tab mode never opens Windows all-system loopback or silently falls back to it.
Existing selected-app fallback behavior remains explicitly disclosed in setup.

## Executed checks

- TypeScript check and production build passed.
- Native x64 helper compiled with Brave discovery included.
- 33 focused tests passed across source discovery, capture coordination, tab
  authorization/lifetime, native supervision and renderer checks.
- Browser setup smoke passed default system capture, app selection, removal of
  join-link controls, online/offline system selection with no meeting requirement,
  tab choice, browser-scope disclosure and narrow overlay checks.
- Real Electron/SQLite Phase 3 smoke passed saved edits and restart behavior.
- Real Brave extension replay passed: two synthetic tabs played 440 Hz and 880 Hz;
  selected-tab audio delivered 19 PCM packets, with 440 Hz spectral power over
  twenty million times the other tone's power. Stop rejected subsequent audio.
  This is an isolation/transport test, not a meeting-recognition accuracy test.
- The new installer completed with exit code 0. Installed app.asar matched the
  packaged build. The real profile retained 13 meetings and SQLite integrity was ok.

Normal browser-profile extension installation remains a one-time user setup step.
The replay used an isolated Brave test profile, not the user's normal browser.
Physical microphone, real-call accuracy and other browser releases were not
revalidated by this change. Changes are local and have not been committed/pushed.

Chrome API reference:
https://developer.chrome.com/docs/extensions/reference/api/tabCapture
