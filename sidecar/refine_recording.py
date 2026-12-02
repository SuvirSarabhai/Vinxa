"""One offline refinement request over stdin/stdout. The desktop owns persistence."""
import json
import os
import sys
import threading
import wave
from time import perf_counter

import numpy as np

from .engine import SpeechEngine
from .refinement import prepare_audio, refine_prepared, windows
from .refinement_checkpoint import CheckpointEngine


def refine_recording(request, engine_factory=SpeechEngine, detector=None, *, on_progress=None, on_checkpoint=None):
    language = request['language']
    if language not in ('en', 'hi', 'en-hi', None):
        raise ValueError('Unsupported refinement language')
    inputs = request['inputs']
    if not inputs or set(inputs) - {'mic', 'system'}:
        raise ValueError('Invalid audio sources')
    engine = engine_factory('small', device='cpu', compute_type='int8', cpu_threads=4,
                            local_files_only=True, model_path=request['modelPath'],
                            hotwords=request['hotwords'])
    sources = {}
    started = perf_counter()
    # Sequential sources and bounded decoder windows. No live model runs here.
    for source, path in inputs.items():
        if on_progress:
            on_progress(source, 'preparing', 0, 0)
        with wave.open(path, 'rb') as audio:
            if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth(), audio.getcomptype()) != (16000, 1, 2, 'NONE'):
                raise ValueError('Expected 16 kHz mono PCM WAV')
            count = audio.getnframes()
            if count > 16000 * 60 * 60:
                raise ValueError('Automatic refinement currently supports up to one hour per source')
            raw = audio.readframes(count)
            if len(raw) != count * 2:
                raise ValueError('Truncated audio')
        samples = np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768
        del raw
        prepared = prepare_audio(samples, **({'detector': detector} if detector else {}))
        total = sum(1 for _ in windows(prepared.spans))
        if on_progress:
            on_progress(source, 'transcribing', 0, total)
        checkpointed = CheckpointEngine(engine, request, source, request.get('checkpoints', []), on_checkpoint)
        sources[source] = refine_prepared(checkpointed, prepared, language=language,
            on_progress=(lambda completed: on_progress(source, 'transcribing', completed, total)) if on_progress else None)
        del prepared, samples
    return {'version': 1, 'model': 'small', 'sources': sources,
            'processingSeconds': perf_counter() - started}


def main():
    from .network_policy import install
    install()
    try:
        # Configuration and paths never appear in process arguments or logs.
        line = sys.stdin.buffer.readline(32 * 1024 * 1024 + 1)
        if len(line) > 32 * 1024 * 1024 or not line.endswith(b'\n'):
            raise ValueError('Invalid refinement request')
        request = json.loads(line)
        # The parent keeps stdin open for our lifetime. If it crashes, do not
        # leave native inference competing with a newly launched recording.
        def parent_closed():
            os.read(sys.stdin.fileno(), 1)
            os._exit(2)
        threading.Thread(target=parent_closed, daemon=True).start()
        def send(value):
            sys.stdout.buffer.write((json.dumps(value, ensure_ascii=False, allow_nan=False) + '\n').encode('utf-8'))
            sys.stdout.buffer.flush()
        # Below-normal priority applies to offline work only. Recording cancels
        # and reaps this process before reserving the live decoder.
        if sys.platform == 'win32':
            import ctypes
            kernel = ctypes.windll.kernel32
            kernel.GetCurrentProcess.restype = ctypes.c_void_p
            kernel.SetPriorityClass.argtypes = (ctypes.c_void_p, ctypes.c_uint32)
            kernel.SetPriorityClass(kernel.GetCurrentProcess(), 0x00004000)
        result = refine_recording(request, on_checkpoint=lambda value: send({'type': 'checkpoint', **value}),
            on_progress=lambda source, phase, completed, total:
            send({'type': 'progress', 'source': source, 'phase': phase, 'completed': completed, 'total': total}))
        send({'type': 'result', 'result': result})
        return 0
    except Exception:
        sys.stderr.write('Small refinement failed. Check cached model, WAV files and local runtime.\n')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
