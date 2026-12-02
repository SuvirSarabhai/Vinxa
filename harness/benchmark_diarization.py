"""CPU-only candidate comparison. No changes to transcription configuration.

Run each model in its own process for meaningful RSS measurements. Public short
examples are a smoke test, not a meeting diarization accuracy benchmark.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import time

# The optional speaker wheels live outside the transcription environment.
packages = Path(os.environ.get('LOCALAPPDATA', '.'))/'Vinxa/diarization/packages'
if packages.is_dir():
    sys.path.insert(0, str(packages))

import numpy as np
import psutil
import soundfile as sf

def python_command():
    # Own the actual process, not Windows' venv redirector.
    os.environ['PYTHONPATH'] = os.pathsep.join(sys.path)
    return getattr(sys, '_base_executable', sys.executable)


def extractor(kind, path):
    if kind == 'speechbrain':
        import onnxruntime as ort
        options = ort.SessionOptions()
        options.intra_op_num_threads = options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        session = ort.InferenceSession(str(path), options, providers=['CPUExecutionProvider'])
        def extract(audio):
            return session.run(None, {'wav': audio[None].astype(np.float32), 'lens': np.ones(1, np.float32)})[0].reshape(-1)
    else:
        import sherpa_onnx as so
        engine = so.SpeakerEmbeddingExtractor(so.SpeakerEmbeddingExtractorConfig(model=str(path), num_threads=1, provider='cpu'))
        def extract(audio):
            stream = engine.create_stream()
            stream.accept_waveform(sample_rate=16000, waveform=audio)
            stream.input_finished()
            return np.asarray(engine.compute(stream), np.float32)
    def normalized(audio):
        vector = extract(audio)
        return vector / max(float(np.linalg.norm(vector)), 1e-12)
    return normalized


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--models', default='tmp/diarization-models')
    parser.add_argument('--candidate', choices=['wespeaker', '3dspeaker', 'speechbrain'])
    parser.add_argument('--output', default='tmp/diarization-benchmark.json')
    parser.add_argument('--speech-load', action='store_true')
    parser.add_argument('--load-only', action='store_true')
    args = parser.parse_args()
    folder = Path(args.models)
    audio = [sf.read(folder / name, dtype='float32')[0] for name in ['speaker-a.wav', 'speaker-b.flac']]
    if args.load_only:
        from sidecar.engine import SpeechEngine
        engine = SpeechEngine(local_files_only=True)
        engine.load()
        print('ready', flush=True)
        while True:
            engine.transcribe_samples(audio[0], language='en')
    if not args.candidate:
        results = []
        for kind in ['wespeaker', '3dspeaker', 'speechbrain']:
            cmd = [python_command(), '-m', 'harness.benchmark_diarization', '--candidate', kind, '--models', str(folder)]
            if args.speech_load:
                cmd += ['--speech-load']
            result = subprocess.run(cmd, capture_output=True, text=True, check=True)
            results.append(json.loads(result.stdout))
        report = {'platform': platform.platform(), 'cpu': platform.processor(), 'logicalCpus': psutil.cpu_count(),
                  'memoryGiB': round(psutil.virtual_memory().total / 2**30, 2),
                  'scope': 'Two short public SpeechBrain examples; overlapping crops are not independent test data. No DER or multilingual accuracy claim.',
                  'withExistingSpeechEngine': args.speech_load, 'results': results}
        Path(args.output).write_text(json.dumps(report, indent=2), encoding='utf8')
        print(json.dumps(report, indent=2))
        return
    child = None
    try:
        if args.speech_load:
            child = subprocess.Popen([python_command(), '-m', 'harness.benchmark_diarization', '--load-only', '--models', str(folder)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            if child.stdout.readline().strip() != 'ready':
                raise RuntimeError('Existing transcription model did not load')
        name = 'speechbrain-raw.onnx' if args.candidate == 'speechbrain' else args.candidate + '.onnx'
        path = folder / name
        process = psutil.Process()
        started = time.perf_counter()
        embed = extractor(args.candidate, path)
        load_ms = (time.perf_counter() - started) * 1000
        windows = [x[:32000] for x in audio] + [x[-32000:] for x in audio]
        for x in windows:
            embed(x)
        times, vectors = [], []
        cpu_start = sum(process.cpu_times()[:2])
        start = time.perf_counter()
        rss = process.memory_info().rss
        for _ in range(10):
            for x in windows:
                tick = time.perf_counter()
                vectors.append(embed(x))
                times.append((time.perf_counter() - tick) * 1000)
                rss = max(rss, process.memory_info().rss)
        elapsed = time.perf_counter() - start
        cpu = sum(process.cpu_times()[:2]) - cpu_start
        vectors = vectors[:4]
        same = [float(vectors[0] @ vectors[2]), float(vectors[1] @ vectors[3])]
        different = [float(vectors[i] @ vectors[j]) for i in [0, 2] for j in [1, 3]]
        print(json.dumps({'candidate': args.candidate, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
              'loadMs': round(load_ms, 2), 'meanMs': round(float(np.mean(times)), 2), 'p95Ms': round(float(np.percentile(times, 95)), 2),
              'rssMiB': round(rss / 2**20, 2), 'cpuCorePercentDuringInference': round(100 * cpu / elapsed, 2),
              'estimatedOneWindowPer2sCorePercent': round(100 * cpu / (len(times) * 2), 2),
              'sameSpeakerCosine': same, 'differentSpeakerCosine': different,
              'samplePairSeparation': min(same) > max(different)}))
    finally:
        if child:
            child.terminate()
            child.wait(timeout=10)


if __name__ == '__main__':
    main()
