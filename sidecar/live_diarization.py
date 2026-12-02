"""Independent CPU diarization worker. Never imports or invokes an ASR engine.

stdin/stdout carry bounded JSON lines with copies of 16 kHz PCM. One outstanding
request is enforced by the parent. VAD uses a separate instance of existing
Silero code; speech pipeline state/configuration is never shared.
"""
import base64
import json
import os
import sys
import time
from pathlib import Path

import numpy as np


def local_scorer():
    from sidecar.vad import SileroScorer
    path = os.environ.get('VINXA_LIVE_DIARIZATION_VAD')
    if not path:
        return SileroScorer()
    import onnxruntime as ort
    # Reuse the proven scorer implementation with a dedicated copy of its VAD
    # asset. This does not instantiate or configure the transcription engine.
    scorer = SileroScorer.__new__(SileroScorer)
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    options.log_severity_level = 4
    scorer.session = ort.InferenceSession(path, sess_options=options, providers=['CPUExecutionProvider'])
    if {i.name for i in scorer.session.get_inputs()} != {'input', 'h', 'c'}:
        raise ValueError('Unsupported diarization VAD')
    scorer.reset()
    return scorer


class Embeddings:
    def __init__(self, model):
        import sherpa_onnx as so
        self.engine = so.SpeakerEmbeddingExtractor(so.SpeakerEmbeddingExtractorConfig(
            model=str(model), num_threads=1, provider='cpu'))

    def __call__(self, audio):
        stream = self.engine.create_stream()
        stream.accept_waveform(sample_rate=16000, waveform=np.asarray(audio, np.float32))
        stream.input_finished()
        if not self.engine.is_ready(stream):
            raise ValueError('Insufficient speech')
        vector = np.asarray(self.engine.compute(stream), np.float32)
        norm = np.linalg.norm(vector)
        if not np.isfinite(vector).all() or norm < 1e-8:
            raise ValueError('Invalid embedding')
        return vector / norm


class Analyzer:
    def __init__(self, embed, scorer_factory=None):
        self.embed = embed
        self.scorer_factory = scorer_factory or local_scorer
        self.scorers = {}
        self.ends = {}

    def process(self, source, start_sample, audio):
        if source not in ('mic', 'system') or not 0 < len(audio) <= 32000:
            raise ValueError('Invalid diarization audio')
        if source not in self.scorers:
            self.scorers[source] = self.scorer_factory()
        scorer = self.scorers[source]
        if self.ends.get(source) != start_sample:
            scorer.reset()
        self.ends[source] = start_sample + len(audio)
        spans, speech = [], []
        for offset in range(0, len(audio), 512):
            chunk = audio[offset:offset+512]
            padded = np.pad(chunk, (0, 512-len(chunk)))
            if scorer(padded) >= 0.5:
                speech.append(chunk)
                a, b = offset, offset+len(chunk)
                if spans and spans[-1][1] == a:
                    spans[-1][1] = b
                else:
                    spans.append([a, b])
        samples = np.concatenate(speech) if speech else np.empty(0, np.float32)
        result = {'speechMs': len(samples)/16, 'spans': spans, 'embedding': None}
        if len(samples) < 19200:
            return result
        # Compare two independently supported halves to reject window boundaries
        # containing different voices. This is not a source-separation model.
        half = len(samples)//2
        left, right = self.embed(samples[:half]), self.embed(samples[half:])
        consistency = float(left @ right)
        result['consistency'] = consistency
        if consistency < 0.4:
            return result
        vector = left + right
        vector /= np.linalg.norm(vector)
        result['embedding'] = vector.tolist()
        return result


def main():
    from sidecar.network_policy import install
    install()
    try:
        import psutil
        if sys.platform == 'win32':
            psutil.Process().nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
    except (ImportError, OSError):
        pass
    model = Path(os.environ['VINXA_LIVE_DIARIZATION_MODEL'])
    analyzer = Analyzer(Embeddings(model))
    try:
        import psutil
        process = psutil.Process()
        cpu_start = sum(process.cpu_times()[:2])
    except ImportError:
        process = None
    print(json.dumps({'type': 'ready'}), flush=True)
    while True:
        line = sys.stdin.buffer.readline(100000)
        if not line:
            return 0
        if len(line) >= 100000:
            raise ValueError('Oversized request')
        value = json.loads(line)
        pcm = base64.b64decode(value['pcm'], validate=True)
        if not 0 < len(pcm) <= 64000 or len(pcm) % 2:
            raise ValueError('Invalid PCM length')
        audio = np.frombuffer(pcm, dtype='<i2').astype(np.float32)/32768
        started = time.perf_counter()
        result = analyzer.process(value['source'], value['startSample'], audio)
        if process:
            result['rssMiB'] = process.memory_info().rss / 2**20
            result['cpuSeconds'] = sum(process.cpu_times()[:2]) - cpu_start
        print(json.dumps({'type': 'evidence', 'requestId': value['requestId'], **result,
                          'inferenceMs': (time.perf_counter()-started)*1000}, separators=(',', ':')), flush=True)


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception:
        sys.stderr.write('Local diarization unavailable. Check its separate runtime and model.\n')
        raise SystemExit(1)
