"""Bounded offline speech refinement on the original, uncompressed timeline."""
from dataclasses import dataclass
import math
from time import perf_counter
import unicodedata

import numpy as np

from .local_agreement import normalized
from .vad import SileroScorer, VadGate

RATE = 16000


def speech_spans(samples):
    """Use the same endpoint gate as live speech; never concatenate VAD regions."""
    gate = VadGate(SileroScorer())
    result, active = [], None
    def collect(events):
        nonlocal active
        for event in events:
            if event.kind == 'start':
                active = event.sample
            elif active is not None:
                if event.sample > active:
                    result.append((active, event.sample))
                active = None
    for start in range(0, len(samples), 1600):
        collect(gate.feed(samples[start:start + 1600]))
    collect(gate.flush())
    return result


@dataclass(frozen=True)
class PreparedAudio:
    samples: np.ndarray
    spans: tuple
    stats: dict


def prepare_audio(samples, detector=speech_spans):
    samples = np.asarray(samples, dtype=np.float32)
    if samples.ndim != 1 or not np.isfinite(samples).all() or (len(samples) and np.max(np.abs(samples)) > 1):
        raise ValueError('Expected finite mono PCM samples within full scale.')
    spans = []
    if np.any(samples):
        for start, end in detector(samples):
            if (not isinstance(start, (int, np.integer)) or not isinstance(end, (int, np.integer)) or
                    not 0 <= start < end <= len(samples) or (spans and start < spans[-1][0])):
                raise ValueError('Invalid speech boundaries; original audio offsets must be preserved.')
            if spans and start <= spans[-1][1]:
                spans[-1] = (spans[-1][0], max(spans[-1][1], int(end)))
            else:
                spans.append((int(start), int(end)))
    rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2))) if len(samples) else 0.0
    frame_count = (len(samples) + 319) // 320
    quiet = sum(float(np.sqrt(np.mean(samples[i:i + 320].astype(np.float64) ** 2))) < 0.003
                for i in range(0, len(samples), 320))
    stats = {'sampleCount': len(samples), 'audioSeconds': len(samples) / RATE,
             'rmsDbFS': 20 * math.log10(rms) if rms else None,
             'peakAmplitude': float(np.max(np.abs(samples))) if len(samples) else 0.0,
             'fullScaleSamples': int(np.count_nonzero((samples <= -1) | (samples >= 32767 / 32768))),
             'quiet20msFrameFraction': quiet / frame_count if frame_count else 1.0,
             'detectedSpeechSeconds': sum(end - start for start, end in spans) / RATE,
             'speechRegionCount': len(spans)}
    return PreparedAudio(samples, tuple(spans), stats)


def windows(spans, core_samples=96000, context_samples=4800):
    if not 16000 <= core_samples <= 320000 or not 0 <= context_samples <= 16000:
        raise ValueError('Invalid refinement window size.')
    for start, end in spans:
        for core_start in range(start, end, core_samples):
            core_end = min(end, core_start + core_samples)
            yield (core_start, core_end, max(start, core_start - context_samples),
                   min(end, core_end + context_samples))


def refine_prepared(engine, prepared, *, beam_size=1, language='en-hi', on_progress=None):
    """Decode bounded windows; return only validated original-file timestamps.

    Overlap provides context. Midpoint ownership assigns each word to one core
    window. This is not speaker diarization or a guarantee of correct words.
    """
    if beam_size not in range(1, 6):
        raise ValueError('Beam size must be between 1 and 5.')
    started = perf_counter()
    total_inference = 0.0
    segments, chunks = [], []
    rejected = filtered = outside = unrecognized = 0
    unexpected_letters = set()
    repetitions = 0
    previous_token, token_run = None, 0
    duration_ms = len(prepared.samples) * 1000 // RATE
    for core_start, core_end, left, right in windows(prepared.spans):
        result = engine.transcribe_samples(prepared.samples[left:right], language=language,
                                           beam_size=beam_size, offset=left)
        total_inference += result.inference_seconds
        filtered += result.segments_filtered
        outside += result.words_outside_window
        accepted = []
        valid_decoded = 0
        for word in result.words:
            if (not isinstance(word.start, (int, np.integer)) or not isinstance(word.end, (int, np.integer)) or
                    not left <= word.start < word.end <= right or
                    word.start * 1000 // RATE >= word.end * 1000 // RATE):
                rejected += 1
                continue
            valid_decoded += 1
            if not core_start * 2 <= word.start + word.end < core_end * 2:
                continue  # This word belongs to the adjacent core, not this overlap.
            if accepted and (word.start < accepted[-1].start or word.end < accepted[-1].end):
                rejected += 1
                continue
            if word.text.strip():
                accepted.append(word)
        if accepted:
            text = ' '.join(word.text.strip() for word in accepted)
            start_ms, end_ms = accepted[0].start * 1000 // RATE, accepted[-1].end * 1000 // RATE
            if not 0 <= start_ms < end_ms <= duration_ms:
                raise ValueError('Refinement produced timestamps outside the source audio.')
            segments.append({'text': text, 'start_ms': int(start_ms), 'end_ms': int(end_ms),
                             'words': [{'text': word.text.strip(), 'start_ms': int(word.start*1000//RATE),
                                        'end_ms': int(word.end*1000//RATE)} for word in accepted]})
            for char in text:
                if char.isalpha():
                    name = unicodedata.name(char, '')
                    if language in ('en-hi', 'en', 'hi') and not name.startswith(('LATIN ', 'DEVANAGARI ')):
                        unexpected_letters.add(name or f'U+{ord(char):04X}')
            for word in text.split():
                token = normalized(word)
                if not token:
                    continue
                token_run = token_run + 1 if token == previous_token else 1
                previous_token = token
                repetitions += int(token_run == 3)
        elif not valid_decoded:
            unrecognized += 1
        chunks.append({'coreStartMs': core_start / 16, 'coreEndMs': core_end / 16,
                       'inputStartMs': left / 16, 'inputEndMs': right / 16,
                       'inferenceSeconds': result.inference_seconds, 'acceptedWords': len(accepted)})
        if on_progress:
            on_progress(len(chunks))
    warnings = []
    if rejected or outside:
        warnings.append('Some model word timestamps were rejected; inspect for missing words.')
    if unexpected_letters:
        warnings.append('Letters outside Latin/Devanagari were generated; review against the audio.')
    if repetitions:
        warnings.append('Repeated words were detected; check whether they were actually spoken.')
    if unrecognized or filtered:
        warnings.append('Some detected speech had no accepted words or failed model confidence checks.')
    if not prepared.spans and np.any(prepared.samples):
        warnings.append('VAD detected no speech in nonzero audio; check the source before accepting an empty transcript.')
    duration = prepared.stats['audioSeconds']
    return {'status': 'needs_review' if warnings else ('completed' if prepared.spans else 'silent_or_empty'),
            **prepared.stats, 'inferenceSeconds': total_inference,
            'realTimeFactor': total_inference / duration if duration else None,
            'processingWallSeconds': perf_counter() - started, 'segments': segments, 'chunks': chunks,
            'timestampRejectedWords': rejected + outside, 'engineFilteredSegments': filtered,
            'unrecognizedSpeechChunks': unrecognized, 'unexpectedLetters': sorted(unexpected_letters),
            'repeatedWordRuns': repetitions, 'warnings': warnings,
            'timestampPolicy': 'Original 16 kHz sample offsets; no concatenated-silence remapping.'}
