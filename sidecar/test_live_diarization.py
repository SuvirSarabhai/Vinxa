import unittest
import numpy as np
from sidecar.live_diarization import Analyzer


class Scorer:
    def reset(self):
        pass

    def __call__(self, samples):
        return 1.0 if np.max(np.abs(samples)) > 0.01 else 0.0


class LiveDiarizationTests(unittest.TestCase):
    def test_short_speech_silence_and_discontinuities(self):
        calls = []
        def embed(audio):
            calls.append(len(audio))
            return np.eye(1, 32)[0]
        analyzer = Analyzer(embed, Scorer)
        self.assertIsNone(analyzer.process('system', 0, np.ones(8000))['embedding'])
        self.assertIsNone(analyzer.process('system', 32000, np.zeros(32000))['embedding'])
        self.assertEqual(calls, [])
        evidence = analyzer.process('system', 64000, np.ones(32000))
        self.assertEqual(evidence['spans'], [[0, 32000]])
        self.assertEqual(len(evidence['embedding']), 32)
        self.assertEqual(len(calls), 2)

    def test_mixed_window_stays_unknown(self):
        def embed(audio):
            result = np.zeros(32)
            result[0 if audio.mean() > 0 else 1] = 1
            return result
        analyzer = Analyzer(embed, Scorer)
        result = analyzer.process('mic', 0, np.concatenate([np.ones(16000), -np.ones(16000)]))
        self.assertIsNone(result['embedding'])

    def test_bounds(self):
        analyzer = Analyzer(lambda audio: np.ones(32), Scorer)
        for audio in [np.zeros(0), np.zeros(32001)]:
            with self.assertRaises(ValueError):
                analyzer.process('system', 0, audio)


if __name__ == '__main__':
    unittest.main()
