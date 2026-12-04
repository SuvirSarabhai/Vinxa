"""Explicit model acquisition worker. Never used by the recording server."""
import json
import sys
from pathlib import Path

MODELS = ("tiny.en", "base.en", "base", "small", "medium", "large-v3", "speaker-diarization")
FILES = ("config.json", "tokenizer.json", "preprocessor_config.json", "model.bin", "vocabulary.json", "vocabulary.txt")


def install(model, cache, download=None):
    if model not in MODELS:
        raise ValueError("Unsupported model")
    if model == 'speaker-diarization':
        from sidecar.install_diarization import install as install_speakers
        print(json.dumps({'file': 'model.bin'}), flush=True)
        install_speakers()
        return
    if download is None:
        from huggingface_hub import snapshot_download
        download = snapshot_download
    # Fixed repository/file allowlist; no executable code or remote model code.
    print(json.dumps({"file": "model.bin"}), flush=True)
    path = Path(download(repo_id=f"Systran/faster-whisper-{model}", allow_patterns=list(FILES),
                         cache_dir=str(cache), token=False, endpoint="https://huggingface.co", max_workers=2))
    for filename in ("config.json", "tokenizer.json", "model.bin"):
        if not (path / filename).is_file() or (path / filename).stat().st_size == 0:
            raise ValueError("Incomplete model file")


def main():
    try:
        if len(sys.argv) != 3 or sys.argv[1] != '--install-model':
            raise ValueError("Invalid model installation request")
        import os
        from pathlib import Path
        cache = Path(os.environ["VINXA_MODEL_DIR"])
        install(sys.argv[2], cache)
        return 0
    except Exception:
        # Do not forward Hub URLs, local paths or inherited credentials to UI.
        sys.stderr.write("Model download failed. Check internet access and available storage, then retry.\n")
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
