import unittest

import numpy as np

from voice_following import follow_voice, pitch

RATE = 24000


def voice(f0: float, seconds: float = 1.0) -> np.ndarray:
    """A vowel-like tone: a fundamental and its first harmonics."""
    t = np.arange(int(seconds * RATE)) / RATE
    return sum(np.sin(2 * np.pi * f0 * k * t) / k for k in range(1, 6))


class VoiceFollowingTest(unittest.TestCase):
    def test_reads_the_fundamental_of_a_low_and_a_high_voice(self):
        self.assertAlmostEqual(float(np.median(pitch(voice(118.0), RATE))), 118.0, delta=2.0)
        self.assertAlmostEqual(float(np.median(pitch(voice(220.0), RATE))), 220.0, delta=3.0)

    def test_silence_has_no_voiced_frames(self):
        sound = np.concatenate([voice(200.0, 0.5), np.zeros(RATE)])
        self.assertLess(len(pitch(sound, RATE)), 55)

    def test_a_clip_that_takes_the_reference_moves_all_the_way_and_one_that_ignores_it_not_at_all(self):
        reference, without = pitch(voice(120.0), RATE), pitch(voice(220.0), RATE)
        self.assertAlmostEqual(follow_voice(reference, pitch(voice(120.0), RATE), without)["moved"], 1.0, delta=0.05)
        self.assertAlmostEqual(follow_voice(reference, pitch(voice(220.0), RATE), without)["moved"], 0.0, delta=0.05)


if __name__ == "__main__":
    unittest.main()
