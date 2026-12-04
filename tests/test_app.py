import importlib.util
import json
from pathlib import Path
import subprocess
import shutil
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen


class AppTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(importlib.util.find_spec('app'), 'GUIサーバーが必要です')
        import app
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / 'source').mkdir()
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                        'sine=frequency=440:duration=1.2',
                        str(self.root / 'source' / '曲 01.wav')], check=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                        'color=s=320x180:r=25:d=0.4', '-c:v', 'libx264',
                        str(self.root / 'source' / 'loop.mp4')], check=True)
        self.server = app.make_server(self.root, port=0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = f'http://127.0.0.1:{self.server.server_port}'

    def request(self, path, payload=None, headers=None):
        data = json.dumps(payload).encode() if payload is not None else None
        req = Request(self.base + path, data=data,
                      headers=headers or {'Content-Type': 'application/json'})
        with urlopen(req, timeout=20) as response:
            return json.load(response)

    def test_library_render_and_download(self):
        library = self.request('/api/library')
        self.assertEqual([p['name'] for p in library['audio']], ['曲 01.wav'])
        self.assertEqual(len(library['video']), 1)
        self.request('/api/render', {'tracks': ['曲 01.wav'], 'video': 'loop.mp4',
                                    'fade': 0.5, 'filename': '日本語 test.mp4', 'folder': ''})
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            job = self.request('/api/job')
            if job['status'] in ('done', 'error', 'cancelled'):
                break
            time.sleep(0.05)
        self.assertEqual(job['status'], 'done', job)
        self.assertTrue((self.root / 'output' / '日本語 test.mp4').exists())
        with urlopen(Request(self.base + '/result', headers={'Range': 'bytes=0-31'})) as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(len(response.read()), 32)
        with urlopen(self.base + '/result') as response:
            self.assertIn(b'ftyp', response.read(32))

    def test_gui_is_served(self):
        with urlopen(self.base) as response:
            self.assertIn('TubeMaker', response.read().decode())
        for path in ('/app.js', '/style.css'):
            with urlopen(self.base + path) as response:
                self.assertGreater(len(response.read()), 0)

    def test_independent_paths_render_and_persist(self):
        import app
        external = tempfile.TemporaryDirectory(prefix='TubeMaker 日本語 ')
        self.addCleanup(external.cleanup)
        source = Path(external.name).resolve() / '入力素材'
        output = Path(external.name).resolve() / '別の保存先'
        shutil.copytree(self.root / 'source', source)
        configured = {'input_dir': str(source), 'output_dir': str(output)}
        self.assertEqual(self.request('/api/paths', configured), configured)
        self.assertEqual(app.State(self.root).paths(), configured)
        library = self.request('/api/library')
        self.assertEqual(library['audio'][0]['name'], '曲 01.wav')
        self.request('/api/render', {'tracks': ['曲 01.wav'], 'video': 'loop.mp4',
                                    'filename': 'result.mp4', 'folder': '追加フォルダ'})
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            job = self.request('/api/job')
            if job['status'] != 'running':
                break
            time.sleep(0.05)
        self.assertEqual(job['status'], 'done', job)
        self.assertTrue((output / '追加フォルダ/result.mp4').is_file())
        self.assertFalse((self.root / 'output/追加フォルダ/result.mp4').exists())

    def test_invalid_paths_and_running_changes_leave_settings_unchanged(self):
        before = self.request('/api/paths')
        for values in ({'input_dir': str(self.root / 'missing'), 'output_dir': str(self.root / 'new')},
                       {'input_dir': 'relative', 'output_dir': str(self.root / 'new')},
                       {'input_dir': str(self.root / 'source'), 'output_dir': str(self.root / 'source/loop.mp4')}):
            with self.assertRaises(HTTPError) as caught:
                self.request('/api/paths', values)
            self.assertEqual(caught.exception.code, 400)
            caught.exception.close()
            self.assertEqual(self.request('/api/paths'), before)
        self.server.state.update(status='running')
        with self.assertRaises(HTTPError) as caught:
            self.request('/api/paths', before)
        self.assertEqual(caught.exception.code, 400)
        caught.exception.close()
        self.server.state.update(status='idle')

    def test_rejects_path_escape_and_foreign_origin(self):
        payload = {'tracks': ['曲 01.wav'], 'video': 'loop.mp4', 'fade': 0.5,
                   'filename': 'test.mp4', 'folder': '../source'}
        with self.assertRaises(HTTPError) as caught:
            self.request('/api/render', payload)
        self.assertEqual(caught.exception.code, 400)
        caught.exception.close()
        with self.assertRaises(HTTPError) as caught:
            self.request('/api/cancel', {}, {'Content-Type': 'application/json',
                                            'Origin': 'https://example.com'})
        self.assertEqual(caught.exception.code, 403)
        caught.exception.close()
        with self.assertRaises(HTTPError) as caught:
            self.request('/media?name=../app.py')
        self.assertEqual(caught.exception.code, 400)
        caught.exception.close()


if __name__ == '__main__':
    unittest.main()
