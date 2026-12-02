"""Bounded, text-free performance logs; failures never interrupt recording."""
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
from time import time


class PerformanceLog:
    def __init__(self):
        self.logger = logging.getLogger('vinxa.live.performance')
        self.logger.propagate = False
        self.logger.setLevel(logging.INFO)
        if not self.logger.handlers:
            try:
                root = Path(os.environ.get('VINXA_PERFORMANCE_DIR') or
                    Path(os.environ.get('LOCALAPPDATA', Path.home() / '.cache')) / 'Vinxa' / 'diagnostics')
                root.mkdir(parents=True, exist_ok=True)
                handler = RotatingFileHandler(root / 'live-performance.jsonl', maxBytes=1024 * 1024,
                                              backupCount=3, encoding='utf-8')
                handler.setFormatter(logging.Formatter('%(message)s'))
                self.logger.addHandler(handler)
            except OSError:
                self.logger.addHandler(logging.NullHandler())

    def record(self, kind, **values):
        # Call sites supply only timings, counts, enum settings and sample bounds.
        # No recognized text, paths, hotword strings, prompts or audio.
        try:
            self.logger.info(json.dumps({'kind': kind, 'time': time(), **values}, allow_nan=False))
        except (OSError, ValueError, TypeError):
            pass
