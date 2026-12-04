import sys


if __name__ == "__main__":
    if '--install-model' in sys.argv:
        from sidecar.install_model import main
    elif '--enhance' in sys.argv:
        from sidecar.enhance_recording import main
    elif '--refine' in sys.argv:
        from sidecar.refine_recording import main
    elif '--cluster' in sys.argv:
        from sidecar.diarize import main
    else:
        from sidecar.server import main
    raise SystemExit(main())
