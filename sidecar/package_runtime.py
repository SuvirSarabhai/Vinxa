import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid


MODELS = ("base.en", "base", "small", "tiny.en", "medium", "large-v3")
MODEL_FILES = ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json",
               "vocabulary.json", "vocabulary.txt", "LICENSE", "README.md")
SPEAKER_MODEL_SHA256 = "98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5"


def selected_model(model, path=None):
    if model not in MODELS:
        raise ValueError("Unsupported bundled model")
    if path is None:
        from huggingface_hub import try_to_load_from_cache
        from .engine import model_cache
        weights = try_to_load_from_cache(repo_id=f"Systran/faster-whisper-{model}",
                                         filename="model.bin", cache_dir=str(model_cache()))
        if not isinstance(weights, str):
            raise ValueError("The selected model is missing from the cache. Prepare the model cache first.")
        path = Path(weights).parent
    directory = Path(path).expanduser().resolve()
    for required in ("model.bin", "config.json", "tokenizer.json"):
        if not (directory / required).is_file():
            raise ValueError("The selected converted model is incomplete. Prepare the model cache first.")
    return directory


def build_arguments(root):
    build = root / "build" / "python"
    args = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--onedir", "--console", "--noupx",
            "--name", "vinxa-sidecar", "--distpath", str(build / "dist"),
            "--workpath", str(build / "work"), "--specpath", str(build), "--paths", str(root),
            "--add-data", f"{root / 'sidecar' / 'wire-schema.json'}:sidecar"]
    for package in ("faster_whisper", "ctranslate2", "onnxruntime", "tokenizers", "huggingface_hub",
                    "websockets", "jsonschema", "referencing", "jsonschema_specifications", "av"):
        args.extend(["--collect-all", package])
    for package in ("faster-whisper", "jsonschema", "websockets"):
        args.extend(["--recursive-copy-metadata", package])
    # Phase 5 remains optional: normal packaging does not acquire new models.
    if os.environ.get("VINXA_PACKAGE_DIARIZATION") == "1":
        args.extend(["--collect-all", "sherpa_onnx"])
    for package in ("torch", "tensorflow", "pytest"):
        args.extend(["--exclude-module", package])
    args.append(str(root / "sidecar" / "entrypoint.py"))
    return args


def bundled_models(model, model_path=None):
    directories = {model: selected_model(model, model_path)}
    for name in ('base', 'small'):
        if name not in directories:
            directories[name] = selected_model(name)
    return directories


def build_runtime(model, model_path=None):
    if sys.platform != "win32":
        raise RuntimeError("Build the Windows speech runtime on Windows.")
    root = Path(__file__).resolve().parents[1]
    build = (root / "build").resolve()
    if build.parent != root or any(not path.resolve().is_relative_to(build)
                                  for path in (build / "python", build / "python/dist", build / "python/work")):
        raise RuntimeError("Generated build paths must stay inside the project's build directory.")
    directories = bundled_models(model, model_path)
    subprocess.run(build_arguments(root), cwd=root, check=True)
    frozen = build / "python" / "dist" / "vinxa-sidecar"
    if not (frozen / "vinxa-sidecar.exe").is_file():
        raise RuntimeError("The frozen speech executable was not produced.")
    stage = build / f"sidecar-stage-{uuid.uuid4().hex}"
    shutil.copytree(frozen, stage)
    for name, directory in directories.items():
        destination = stage / "models" / name
        destination.mkdir(parents=True)
        for filename in MODEL_FILES:
            if (directory / filename).is_file():
                shutil.copy2(directory / filename, destination / filename)
    (stage / "runtime.json").write_text(json.dumps({"runtime": "pyinstaller-onedir", "model": model,
        "modelPath": f"models/{model}", "models": list(directories), "python": sys.version.split()[0]}, indent=2), encoding="utf8")
    target = build / "sidecar"
    backup = build / f"sidecar-backup-{uuid.uuid4().hex}"
    if any(path.resolve().parent != build for path in (stage, target, backup)):
        raise RuntimeError("Runtime output must stay inside the project's build directory.")
    if target.exists():
        target.rename(backup)
        print(f"Previous generated runtime retained at {backup}")
    try:
        stage.rename(target)
    except OSError:
        if backup.exists() and not target.exists():
            backup.rename(target)
        raise
    print(f"Windows speech runtime and cached {', '.join(directories)} files prepared at {target}")


def diarization_assets():
    home = Path(os.environ["LOCALAPPDATA"]) / "Vinxa" / "diarization"
    config_path = home / "runtime.json"
    if not config_path.is_file():
        raise ValueError("Run scripts/setup-diarization.py before packaging speaker attribution.")
    config = json.loads(config_path.read_text(encoding="utf8"))
    packages, model, vad = (Path(config[key]) for key in ("pythonPath", "model", "vad"))
    if not all(path.is_file() for path in (model, vad)) or not (packages / "sherpa_onnx").is_dir():
        raise ValueError("The separate speaker runtime is incomplete; rerun scripts/setup-diarization.py.")
    if hashlib.sha256(model.read_bytes()).hexdigest() != SPEAKER_MODEL_SHA256:
        raise ValueError("The speaker model checksum does not match the pinned release.")
    return packages, model, vad


def diarization_arguments(root, packages):
    build = root / "build" / "python"
    args = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--onedir", "--console", "--noupx",
            "--name", "vinxa-diarization", "--distpath", str(build / "dist"),
            "--workpath", str(build / "diarization-work"), "--specpath", str(build),
            "--paths", str(root), "--paths", str(packages)]
    for package in ("sherpa_onnx", "onnxruntime", "numpy", "psutil"):
        args.extend(["--collect-all", package])
    args.extend(["--recursive-copy-metadata", "sherpa-onnx"])
    for package in ("torch", "tensorflow", "faster_whisper", "ctranslate2"):
        args.extend(["--exclude-module", package])
    args.append(str(root / "sidecar" / "diarization_entrypoint.py"))
    return args


def build_diarization():
    if sys.platform != "win32":
        raise RuntimeError("Build the Windows speaker runtime on Windows.")
    root = Path(__file__).resolve().parents[1]
    build = (root / "build").resolve()
    packages, model, vad = diarization_assets()
    env = {**os.environ, "PYTHONPATH": str(packages), "PYTHONNOUSERSITE": "1"}
    subprocess.run(diarization_arguments(root, packages), cwd=root, env=env, check=True)
    frozen = build / "python" / "dist" / "vinxa-diarization"
    if not (frozen / "vinxa-diarization.exe").is_file():
        raise RuntimeError("The frozen speaker executable was not produced.")
    stage = build / f"diarization-stage-{uuid.uuid4().hex}"
    shutil.copytree(frozen, stage)
    shutil.copy2(model, stage / "speaker.onnx")
    shutil.copy2(vad, stage / "vad.onnx")
    segmentation = model.parent / 'segmentation.onnx'
    if not segmentation.is_file():
        raise ValueError('Install speaker segmentation with scripts/setup-diarization.py before packaging.')
    shutil.copy2(segmentation, stage / 'segmentation.onnx')
    license_path = model.parent / 'segmentation-LICENSE'
    if license_path.is_file():
        shutil.copy2(license_path, stage / 'segmentation-LICENSE')
    (stage / "runtime.json").write_text(json.dumps({"runtime": "pyinstaller-onedir",
        "model": "speaker.onnx", "vad": "vad.onnx"}, indent=2), encoding="utf8")
    target = build / "diarization"
    backup = build / f"diarization-backup-{uuid.uuid4().hex}"
    if any(path.resolve().parent != build for path in (stage, target, backup)):
        raise RuntimeError("Speaker output paths must stay inside the project's build directory.")
    if target.exists():
        target.rename(backup)
        print(f"Previous generated speaker runtime retained at {backup}")
    try:
        stage.rename(target)
    except OSError:
        if backup.exists() and not target.exists():
            backup.rename(target)
        raise
    print(f"Windows speaker runtime prepared at {target}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", choices=MODELS, default=os.environ.get("VINXA_SPEECH_MODEL") or "base")
    parser.add_argument("--model-path", type=Path)
    parser.add_argument("--diarization-only", action="store_true")
    args = parser.parse_args()
    if not args.diarization_only:
        build_runtime(args.model, args.model_path)
    build_diarization()


if __name__ == "__main__":
    main()
