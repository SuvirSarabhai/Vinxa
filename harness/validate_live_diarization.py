"""Real production-worker replay beside the unchanged existing speech engine."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--load', action='store_true')
    parser.add_argument('--mode', choices=['idle', 'speech'], default='speech')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    stop = root / 'tmp/diarization-load.stop'
    report_path = root / 'tmp/diarization-transcript-regression.json'
    if args.load:
        import soundfile as sf
        from sidecar.engine import SpeechEngine
        audio, _ = sf.read(root / 'tmp/diarization-models/speaker-a.wav', dtype='float32')
        engine = SpeechEngine(local_files_only=True)
        engine.load()
        def recognize():
            result = engine.transcribe_samples(audio, language='en')
            return [(w.text, w.start, w.end) for w in result.words]
        baseline = recognize()
        print('ready', flush=True)
        runs, mismatches = 0, 0
        while not stop.exists():
            result = recognize()
            runs += 1
            mismatches += int(result != baseline)
        report_path.write_text(json.dumps({'model':'existing base.en CPU/int8 default', 'runs':runs, 'textOrTimestampMismatches':mismatches,
            'baselineSha256':hashlib.sha256(json.dumps(baseline).encode()).hexdigest(),
            'scope':'Repeated short public sample through unchanged SpeechEngine.transcribe_samples while production diarization ran. Not a capture-device field test.'},indent=2))
        return
    child = None
    try:
        if args.mode == 'speech':
            if stop.exists():
                stop.unlink()
            env = {**os.environ, 'PYTHONPATH':os.pathsep.join(sys.path)}
            child = subprocess.Popen([getattr(sys,'_base_executable',sys.executable), '-m', 'harness.validate_live_diarization', '--load'],
                                     cwd=root, env=env, stdout=subprocess.PIPE, text=True)
            if child.stdout.readline().strip() != 'ready':
                raise RuntimeError('Transcription regression baseline failed')
        env = {**os.environ,'RUN_DIARIZATION_SMOKE':'1','DIARIZATION_BENCHMARK_MODE':args.mode}
        result = subprocess.run(['node', 'node_modules/vitest/vitest.mjs', 'run', 'src/main/diarization/worker.integration.test.ts'], cwd=root, env=env)
        if result.returncode:
            raise RuntimeError('Production worker replay failed')
    finally:
        if child:
            stop.write_text('stop')
            try:
                child.wait(timeout=30)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise
    if args.mode == 'speech':
        report = json.loads(report_path.read_text())
        print(json.dumps(report,indent=2))
        if report['textOrTimestampMismatches']:
            raise RuntimeError('Transcription output changed under load')


if __name__ == '__main__':
    main()
