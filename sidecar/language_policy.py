"""Restrict language selection without another encoder pass or text rewriting."""
from contextlib import contextmanager


class RestrictedLanguageBackend:
    """Delegate native work; filter only the existing language-head result.

    CTranslate2's detect_language accepts encoded features and returns all
    language probabilities. faster-whisper picks the first candidate before
    decoding each segment. Keep its encoder, generation and alignment unchanged.
    """
    def __init__(self, backend, languages):
        self._backend = backend
        self._tokens = frozenset(f"<|{language}|>" for language in languages)

    def __getattr__(self, name):
        return getattr(self._backend, name)

    def detect_language(self, features):
        batches = self._backend.detect_language(features)
        filtered = []
        for candidates in batches:
            allowed = sorted((pair for pair in candidates if pair[0] in self._tokens), key=lambda pair: pair[1], reverse=True)
            if not allowed:
                raise ValueError("Language backend returned no permitted candidates")
            filtered.append(allowed)
        return filtered


@contextmanager
def restrict_languages(whisper, languages):
    """The owning SpeechEngine lock must cover lazy generator consumption."""
    original = whisper.model
    whisper.model = RestrictedLanguageBackend(original, languages)
    try:
        yield
    finally:
        whisper.model = original
