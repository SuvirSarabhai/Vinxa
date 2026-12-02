"""Bound trailing encoder padding for short live snapshots, under the engine lock.

faster-whisper 1.2.1 pads each segment to 3000 mel frames regardless of the
snapshot duration. CTranslate2 supports shorter inputs. Keep every audio frame,
at least one second of right context, and a six-second minimum. This changes
the model's silence context, so recognition quality still needs real validation.
The WAV API and model weights are untouched.
"""
from contextlib import contextmanager
from dataclasses import dataclass
import math
from time import perf_counter

import numpy as np


@dataclass
class LiveInferenceMetrics:
    encoder_seconds: float = 0
    decoder_seconds: float = 0
    alignment_seconds: float = 0
    encoder_calls: int = 0
    encoder_frames: int = 0


def context_frames(sample_count, minimum_seconds=6):
    if not 0 < sample_count <= 480000:
        raise ValueError('Live audio must contain between 1 and 480000 samples')
    if not math.isfinite(minimum_seconds) or not 6 <= minimum_seconds <= 30:
        raise ValueError('Encoder context must be between 6 and 30 seconds')
    # 100 mel frames/sec, even lengths for the stride-two convolution.
    # Round upward in two-second steps to avoid changing context every 100ms.
    seconds = max(minimum_seconds, sample_count / 16000 + 1)
    return min(3000, math.ceil(seconds / 2) * 200)


@contextmanager
def live_encoder_context(model, sample_count, minimum_seconds=6):
    """Scope wrappers to one lazy inference; restore even on native failures.

    Only crop the trailing feature padding; never resample, rewrite positions,
    truncate audio, disable alignment, or add another inference pass.
    """
    frames = context_frames(sample_count, minimum_seconds)
    metrics = LiveInferenceMetrics()
    restorations = []

    def wrap(name, field):
        original = getattr(model, name)
        owned = name in model.__dict__ or not hasattr(type(model), name)
        prior = original

        def invoke(*args, **kwargs):
            if name == 'encode':
                features, *rest = args
                if features.ndim == 2:
                    features = np.ascontiguousarray(features[:, :frames])
                elif features.ndim == 3:
                    features = np.ascontiguousarray(features[:, :, :frames])
                else:
                    raise ValueError('Unexpected encoder feature dimensions')
                metrics.encoder_calls += 1
                metrics.encoder_frames = max(metrics.encoder_frames, features.shape[-1])
                args = (features, *rest)
            started = perf_counter()
            try:
                return original(*args, **kwargs)
            finally:
                setattr(metrics, field, getattr(metrics, field) + perf_counter() - started)

        restorations.append((name, owned, prior))
        setattr(model, name, invoke)

    try:
        wrap('encode', 'encoder_seconds')
        wrap('generate_with_fallback', 'decoder_seconds')
        wrap('find_alignment', 'alignment_seconds')
        yield metrics
    finally:
        for name, owned, prior in reversed(restorations):
            if owned:
                setattr(model, name, prior)
            else:
                delattr(model, name)
