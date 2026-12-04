"""Explicit offline transcript versions; never part of live capture or ASR."""
import json
import os
import sys
import threading
import wave
import time


def parent_closed():
    if os.name == 'nt':
        # A blocking CRT read holds stdin's descriptor lock on Windows. Native
        # imports (including NumPy) inspect that descriptor and can deadlock.
        import ctypes
        import msvcrt
        kernel = ctypes.windll.kernel32
        kernel.PeekNamedPipe.argtypes = (ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint,
                                        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)
        handle = ctypes.c_void_p(msvcrt.get_osfhandle(sys.stdin.fileno()))
        while kernel.PeekNamedPipe(handle, None, 0, None, None, None):
            time.sleep(.25)
    else:
        os.read(sys.stdin.fileno(), 1)
    os._exit(2)


def enhance(request, model_factory=None, progress=lambda *_: None):
    model_name = request['model']
    if model_name not in (('tiny.en', 'base.en', 'base', 'small', 'medium', 'large-v3') if request.get('importAudio') else ('small.en', 'small', 'large-v3')):
        raise ValueError('Enhancement requires small.en, small or large-v3')
    if not request.get('inputs') or set(request['inputs']) - {'mic', 'system'}:
        raise ValueError('Invalid saved audio sources')
    if model_factory is None:
        from faster_whisper import WhisperModel
        model_factory = WhisperModel
    lengths = {}
    for source, path in request['inputs'].items():
        with wave.open(path, 'rb') as audio:
            if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (16000, 1, 2):
                raise ValueError('Expected saved mono 16 kHz PCM WAV')
            lengths[source] = audio.getnframes() / 16000
    total = sum(lengths.values())
    progress(0, total)
    model = model_factory(request['modelPath'], device='cpu', compute_type='int8',
                          cpu_threads=2, num_workers=1, local_files_only=True)
    output = []
    completed = 0
    for source, path in request['inputs'].items():
        options = dict(language='en' if model_name.endswith('.en') else request.get('language'), word_timestamps=True, beam_size=5)
        if request.get('hotwords'):
            options['hotwords'] = request['hotwords']
        from contextlib import ExitStack
        with ExitStack() as policies:
            if options['language'] == 'en-hi':
                from .language_policy import restrict_languages
                policies.enter_context(restrict_languages(model, ('en', 'hi')))
                options.update(language='en', multilingual=True)
            segments, _ = model.transcribe(path, **options)
            for segment in segments:
                if not segment.text.strip():
                    continue
                output.append({'source': source, 'startMs': round(segment.start * 1000),
                               'endMs': round(segment.end * 1000), 'text': segment.text if request.get('importAudio') else segment.text.strip(),
                               'words': [{'text': word.word, 'startMs': round(word.start * 1000),
                                          'endMs': round(word.end * 1000)} for word in (segment.words or [])]})
                progress(min(total, completed + min(lengths[source], segment.end)), total)
        completed += lengths[source]
        progress(completed, total)
    return {'model': model_name, 'segments': sorted(output, key=lambda s: (s['startMs'], s['endMs']))}


def main():
    from .network_policy import install
    install()
    try:
        if os.name == 'nt':
            import ctypes
            kernel = ctypes.windll.kernel32
            kernel.GetCurrentProcess.restype = ctypes.c_void_p
            kernel.SetPriorityClass.argtypes = (ctypes.c_void_p, ctypes.c_uint)
            kernel.SetPriorityClass.restype = ctypes.c_int
            if not kernel.SetPriorityClass(kernel.GetCurrentProcess(), 0x4000):
                raise RuntimeError('Unable to set enhancement worker low priority')
        else:
            os.nice(10)
        raw = sys.stdin.buffer.readline(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024 or not raw.endswith(b'\n'):
            raise ValueError('Invalid enhancement request')
        request = json.loads(raw)
        threading.Thread(target=parent_closed, daemon=True).start()
        def send(event):
            print(json.dumps(event, ensure_ascii=False), flush=True)
        result = enhance(request, progress=lambda completed, total: send(
            {'type': 'progress', 'processedSeconds': completed, 'totalSeconds': total}))
        send({'type': 'result', 'result': result})
        return 0
    except Exception:
        # Paths and private recognized speech never enter diagnostic logs.
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
