"""Entry point for the independently packaged speaker worker."""

import sys
if '--cluster' in sys.argv:
    from sidecar.diarize import main
else:
    from sidecar.live_diarization import main


if __name__ == "__main__":
    raise SystemExit(main())
