import array
import importlib.util
import math
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest


class RenderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        for i, frequency in enumerate((440, 880, 1320)):
            subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                            f'sine=frequency={frequency}:sample_rate=48000:duration=1.2',
                            '-y', str(cls.root / f'{i}.wav')], check=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                        'color=c=navy:s=320x180:r=25:d=0.4', '-c:v', 'libx264',
                        '-pix_fmt', 'yuv420p', '-y', str(cls.root / 'loop.mp4')], check=True)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def engine(self):
        self.assertIsNotNone(importlib.util.find_spec('engine'), '動画合成エンジンが必要です')
        import engine
        return engine

    def test_crossfade_keeps_both_tracks_audible_and_loops_video(self):
        engine = self.engine()
        output = self.root / 'crossfade.mp4'
        updates = []
        result = engine.render([self.root / f'{i}.wav' for i in range(3)],
                               self.root / 'loop.mp4', output, fade=0.5,
                               progress=lambda *args: updates.append(args))
        self.assertAlmostEqual(result['duration'], 2.6, places=2)
        info = engine.probe(output)
        self.assertAlmostEqual(info['duration'], 2.6, delta=0.09)
        self.assertEqual(info['video']['codec_name'], 'h264')
        self.assertEqual(info['audio']['codec_name'], 'aac')
        self.assertEqual(result['starts'], [0, 0.7, 1.4])
        self.assertTrue(updates)
        raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(output),
                                       '-ss', '0.9', '-t', '0.1', '-ac', '1',
                                       '-ar', '48000', '-f', 'f32le', '-'])
        samples = array.array('f', raw)
        def amplitude(hz):
            real = sum(x * math.cos(2 * math.pi * hz * n / 48000) for n, x in enumerate(samples))
            imag = sum(x * math.sin(2 * math.pi * hz * n / 48000) for n, x in enumerate(samples))
            return math.hypot(real, imag) / len(samples)
        self.assertGreater(amplitude(440), 0.01)
        self.assertGreater(amplitude(880), 0.01)

    def test_zero_fade_and_single_track(self):
        engine = self.engine()
        for count in (1, 2):
            result = engine.render([self.root / f'{i}.wav' for i in range(count)],
                                   self.root / 'loop.mp4', self.root / f'plain{count}.mp4', fade=0)
            self.assertAlmostEqual(result['duration'], 1.2 * count, places=2)

    def test_rejects_invalid_fade_and_never_overwrites(self):
        engine = self.engine()
        for fade in (-1, float('nan'), float('inf'), 0.7):
            with self.subTest(fade=fade), self.assertRaises(ValueError):
                engine.render([self.root / f'{i}.wav' for i in range(3)],
                              self.root / 'loop.mp4', self.root / 'invalid.mp4', fade=fade)
        output = self.root / 'existing.mp4'
        output.write_bytes(b'keep me')
        with self.assertRaises(FileExistsError):
            engine.render([self.root / '0.wav'], self.root / 'loop.mp4', output)
        self.assertEqual(output.read_bytes(), b'keep me')

    def test_cancellation_does_not_publish_output(self):
        engine = self.engine()
        cancel = threading.Event()
        cancel.set()
        output = self.root / 'cancelled.mp4'
        with self.assertRaises(engine.Cancelled):
            engine.render([self.root / '0.wav'], self.root / 'loop.mp4', output, cancel=cancel)
        self.assertFalse(output.exists())


if __name__ == '__main__':
    unittest.main()
