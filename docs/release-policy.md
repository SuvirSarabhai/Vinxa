# Release and update policy

Vinxa has no automatic updater. Install a new release manually after quitting
from the tray. An ordinary uninstall retains the default profile. Use Settings
for a typed profile reset, or the installed `Uninstall-and-delete-data.cmd`
launcher to explicitly request default-profile removal with Electron Builder's
`--delete-app-data` switch. Its confirmation defaults to keeping data. Custom
profiles, exported copies and separate model caches require separate management.

Current builds are unsigned. Windows may display an unsigned-publisher or
SmartScreen warning. Do not describe these builds as signed or verified by
Microsoft. Distribute to trusted testers and verify the release source/build.
Production distribution requires a code-signing certificate, a signed-release
process and packaged acceptance checks. No signing credential is supplied here.

Electron fuses disable RunAsNode, Node options and CLI inspector flags, and enable
ASAR integrity enforcement. The renderer build removes development WebSocket CSP
allowances. These are package-time settings, not evidence that a specific
installer has passed inspection. Build, inspect and test both installed and
portable artifacts before release. The application version is shown in Settings
under Storage and diagnostics.

Before publishing, run TypeScript/Python tests, hardware and diarization checks,
the 20-minute soak, dependency inventories/audits, a repository/log secret scan,
and clean-Windows install/uninstall checks. A two-hour soak follows the short
run. Do not claim completion of a legal review or a native encryption migration
that has not been performed.
