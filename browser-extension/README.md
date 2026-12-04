# Vinxa Tab Audio

Chrome, Brave and Edge 116+ can capture one chosen tab. A meeting is not required.
The extension captures audio only, never the microphone or video. It restores local
tab playback so you can still hear the page. Audio is sent only to the paired Vinxa
process on 127.0.0.1. Vinxa's selected Offline/Online speech mode still applies;
Online mode sends the selected audio to Deepgram after your recording consent.

## One-time installation

Open your browser's Extensions page (chrome://extensions, brave://extensions or
edge://extensions), enable Developer mode, choose Load unpacked, and select this
folder. Installed Vinxa includes it at `C:\Program Files\Vinxa Desktop\browser-extension`.
Pin Vinxa Tab Audio to the toolbar. Installation must be performed by the user.

## Record

1. In Vinxa recording setup, enable system audio and select **One browser tab**.
2. Copy the tab connection. Keep it private; it authorizes this local connection.
3. Confirm participant consent and start recording. No meeting is required.
4. Open the desired tab in your normal browser. Click the extension, paste the
   connection and choose **Record this tab**. The browser's own capture indicator
   and extension REC badge identify active capture.
5. Stop or Pause in Vinxa, or choose Stop tab capture in the extension.

Vinxa Pause/Stop rejects further tab packets immediately. The extension releases
the tab within its next status check (normally 500 ms). Resume requires clicking
Record this tab again. Switching to another tab does not change the captured tab;
open the extension on the replacement tab and click Record this tab to replace it.
Only one tab is captured at a time. Browser internal pages cannot be recorded.
The connection changes when Vinxa restarts; copy the new connection then.

If the browser stops capture or the transport cannot keep up, the extension stops
rather than accumulating an unlimited audio queue. Reopen it and click Record this
tab again. Use All system audio when you want every application instead.
