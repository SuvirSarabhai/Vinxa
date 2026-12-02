"""Content-addressed decoder checkpoints. The parent persists these in SQLite."""
from dataclasses import asdict
import hashlib
import json
import math
from pathlib import Path

from .engine import WordInference
from .local_agreement import Word


class CheckpointEngine:
    def __init__(self, engine, request, source, saved, publish):
        self.engine, self.source, self.publish = engine, source, publish
        model = Path(request['modelPath']) / 'model.bin'
        stamp = (model.stat().st_size, model.stat().st_mtime_ns) if model.is_file() else None
        # Version changes invalidate outputs if the decode/validation policy changes.
        self.identity = json.dumps([2, request['modelPath'], stamp, request['language'], request['hotwords']],
                                   ensure_ascii=False).encode('utf-8')
        self.saved = {item['key']: item['value'] for item in saved if item.get('source') == source}

    def transcribe_samples(self, samples, **options):
        digest = hashlib.sha256(self.identity)
        digest.update(json.dumps(options, sort_keys=True).encode('utf-8'))
        digest.update(samples.tobytes())
        key = digest.hexdigest()
        cached = self.saved.get(key)
        if cached is not None:
            try:
                words = tuple(Word(**word) for word in cached['words'])
                left, right = options['offset'], options['offset'] + len(samples)
                if any(not isinstance(w.text, str) or not isinstance(w.start, int) or not isinstance(w.end, int) or
                       not left <= w.start < w.end <= right for w in words):
                    raise ValueError('Invalid cached word')
                seconds = cached['inference_seconds']
                if not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or seconds < 0:
                    raise ValueError('Invalid cached timing')
                return WordInference(words, seconds, segments_filtered=cached['segments_filtered'],
                                     words_outside_window=cached['words_outside_window'])
            except (KeyError, TypeError, ValueError):
                pass  # Invalid caches are never accepted as transcript evidence.
        result = self.engine.transcribe_samples(samples, **options)
        value = {'words': [asdict(word) for word in result.words], 'inference_seconds': result.inference_seconds,
                 'segments_filtered': result.segments_filtered, 'words_outside_window': result.words_outside_window}
        if self.publish:
            self.publish({'source': self.source, 'key': key, 'value': value})
        return result
