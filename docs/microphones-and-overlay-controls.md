# Microphone choices and overlay controls — 4 December 2026

Recording setup now exposes real connected audio inputs before recording consent.
It retains System default, includes the communications device and named physical
microphones, and offers Refresh microphones plus automatic device-change refresh.
Unavailable saved selections are visibly marked rather than silently replaced.

The setup window's audio-only permission checks expose device names. Its actual
media permission requests remain denied. No getUserMedia call or microphone
stream is needed for discovery; capture permission remains owned by the consented
recording pipeline. Camera, display-capture and other windows remain denied.

The overlay contains dedicated Minimize, Full screen/Exit full screen, and Close
buttons. They remain available when collapsed. Close hides the overlay and keeps
recording; Stop ends the session. Esc exits full screen. Overlay-only IPC validates
the requested action and sender frame. Existing native title-bar controls remain.

## Verification

- TypeScript and production build passed.
- 13 focused permission/schema/renderer/startup tests passed.
- Full Electron UI smoke passed with an isolated written-sample session: actual
  device enumeration before consent, denied unauthorized microphone access,
  microphone refresh, all overlay window buttons, fullscreen round trip, recording
  continuing after hide, tray reopen, five Pause/Resume cycles, collapsed controls,
  minimum sizes, opacity, dragging, single instance, and no renderer exceptions.
- The first smoke attempt encountered the installed app's Ctrl+Alt+7 registration;
  the successful test used isolated Ctrl+Alt+J/K/L bindings.
- UI screenshots are under release/stitch-ui. Tests did not record physical
  microphone audio or a real meeting.

Changes are local and have not been committed or pushed.
