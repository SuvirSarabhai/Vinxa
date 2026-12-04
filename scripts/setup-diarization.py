"""Provision only diarization, leaving the existing speech environment intact.

Run with the project's existing Python interpreter. Model acquisition is an
explicit setup action; the runtime never downloads anything.
"""
import hashlib
import importlib.metadata
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import shutil
import sys
import urllib.request

MODEL = '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'
SHA256 = '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5'
URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/' + MODEL


def main():
    destination = Path(os.environ['LOCALAPPDATA']) / 'Vinxa' / 'diarization'
    packages = destination / 'packages'
    destination.mkdir(parents=True, exist_ok=True)
    # Dependencies already present in the speech env are read-only. The two new
    # wheels are placed outside that environment; no ASR dependency is upgraded.
    if not (packages / 'onnxruntime').is_dir():
        dependencies = ['sherpa-onnx==1.12.40'] + [name+'=='+importlib.metadata.version(name) for name in ['numpy','onnxruntime','psutil']]
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--disable-pip-version-check',
                        '--target', str(packages), *dependencies], check=True)
    model = destination / MODEL
    if not model.exists():
        temporary = model.with_suffix('.download')
        urllib.request.urlretrieve(URL, temporary)
        if hashlib.sha256(temporary.read_bytes()).hexdigest() != SHA256:
            raise RuntimeError('Speaker model checksum mismatch')
        temporary.replace(model)
    if hashlib.sha256(model.read_bytes()).hexdigest() != SHA256:
        raise RuntimeError('Speaker model checksum mismatch')
    source = destination / 'source'
    (source / 'sidecar').mkdir(parents=True, exist_ok=True)
    repo = Path(__file__).resolve().parents[1]
    for name in ['live_diarization.py','diarize.py','vad.py','network_policy.py']:
        shutil.copy2(repo/'sidecar'/name, source/'sidecar'/name)
    (source/'sidecar/__init__.py').write_text('')
    spec = importlib.util.find_spec('faster_whisper')
    vad = destination/'silero_vad_v6.onnx'
    shutil.copy2(Path(spec.origin).parent/'assets/silero_vad_v6.onnx',vad)
    config = {'python': getattr(sys, '_base_executable', sys.executable),
              'pythonPath': str(packages), 'model': str(model), 'sourceRoot':str(source), 'vad':str(vad)}
    # Probe only the new worker imports, never the transcription engine.
    env = {**os.environ, 'PYTHONPATH': config['pythonPath'], 'PYTHONNOUSERSITE': '1','VINXA_LIVE_DIARIZATION_VAD':str(vad)}
    subprocess.run([config['python'], '-c', 'import sherpa_onnx,numpy,onnxruntime; from sidecar.live_diarization import local_scorer; local_scorer()'],
                   cwd=source, env=env, check=True)
    (destination / 'runtime.json').write_text(json.dumps(config, indent=2), encoding='utf8')
    sys.path.insert(0, str(repo))
    from sidecar.install_diarization import install as install_speakers
    install_speakers(destination)
    print('Local CPU diarization installed. Existing transcription environment unchanged.')


if __name__ == '__main__':
    main()
