"""TubeMaker's dependency-free, loopback-only GUI server."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
from urllib.parse import parse_qs, quote, urlsplit
import webbrowser

import engine

ROOT = Path(__file__).resolve().parent
if getattr(sys, 'frozen', False):
    os.environ['PATH'] = str(ROOT / 'bin') + os.pathsep + '/usr/bin:/bin'
AUDIO = {'.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.aiff', '.aif'}
VIDEO = {'.mp4', '.mov', '.mkv', '.webm', '.m4v'}


def inside(base, name):
    path = (base / name).resolve()
    if not path.is_relative_to(base.resolve()):
        raise ValueError('フォルダの外は指定できません。')
    return path


class State:
    def __init__(self, root):
        self.root = root
        self.lock = threading.RLock()
        self.paths_file = root / '.tubemaker-paths.json'
        self.input_dir = root / 'source'
        self.output_dir = root / 'output'
        try:
            saved = json.loads(self.paths_file.read_text())
            self.input_dir = self.absolute_directory(saved['input_dir'])
            self.output_dir = self.absolute_directory(saved['output_dir'])
        except (OSError, ValueError, TypeError, KeyError):
            self.input_dir, self.output_dir = root / 'source', root / 'output'
        self.cancel = threading.Event()
        self.worker = None
        self.job = {'status': 'idle', 'progress': 0, 'message': '書き出しの準備ができています'}

    @staticmethod
    def absolute_directory(value):
        if not isinstance(value, str) or not value.strip():
            raise ValueError('フォルダの絶対パスを入力してください。')
        path = Path(value).expanduser()
        if not path.is_absolute():
            raise ValueError('フォルダの絶対パスを入力してください。')
        return path.resolve()

    def paths(self):
        with self.lock:
            return {'input_dir': str(self.input_dir), 'output_dir': str(self.output_dir)}

    def configure_paths(self, data):
        with self.lock:
            if self.job['status'] == 'running':
                raise ValueError('書き出し中はパスを変更できません。')
            source = self.absolute_directory(data.get('input_dir'))
            output = self.absolute_directory(data.get('output_dir'))
            if not source.is_dir():
                raise ValueError('入力フォルダが見つかりません。')
            # Check access before replacing either setting.
            with os.scandir(source):
                pass
            if output.exists() and not output.is_dir():
                raise ValueError('出力先にはフォルダを指定してください。')
            if getattr(sys, 'frozen', False) and output.is_relative_to(ROOT):
                raise ValueError('出力フォルダはアプリの外を選択してください。')
            output.mkdir(parents=True, exist_ok=True)
            values = {'input_dir': str(source), 'output_dir': str(output)}
            temporary = self.paths_file.with_suffix('.json.tmp')
            temporary.write_text(json.dumps(values, ensure_ascii=False, indent=2))
            temporary.replace(self.paths_file)
            self.input_dir, self.output_dir = source, output
            return values

    def library(self):
        library = {'audio': [], 'video': [], 'errors': []}
        with self.lock:
            source = self.input_dir
        try:
            files = sorted(source.iterdir(), key=lambda p: p.name.casefold())
        except OSError as error:
            library['errors'].append(f'入力フォルダを開けません: {source} ({error})')
            return library
        for path in files:
            suffix = path.suffix.lower()
            if not path.is_file() or suffix not in AUDIO | VIDEO:
                continue
            try:
                path = inside(source, path.name)
                info = engine.probe(path)
                kind = 'audio' if suffix in AUDIO else 'video'
                if not info[kind]:
                    raise ValueError('使用できるストリームがありません')
                item = {'name': path.name, 'duration': info['duration'],
                        'url': '/media?name=' + quote(path.name)}
                if kind == 'video':
                    item.update({key: info['video'].get(key) for key in
                                 ('width', 'height', 'r_frame_rate')})
                library[kind].append(item)
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                library['errors'].append(f'{path.name}: {error}')
        return library

    def start(self, data):
        with self.lock:
            return self._start(data)

    def _start(self, data):
        names = data.get('tracks', [])
        if not isinstance(names, list) or not names or len(names) > 100:
            raise ValueError('音源を1〜100曲選んでください。')
        source = self.input_dir
        tracks = [inside(source, str(name)) for name in names]
        video = inside(source, str(data.get('video', '')))
        if any(not p.is_file() or p.suffix.lower() not in AUDIO for p in tracks):
            raise ValueError('音源が見つかりません。素材を再読み込みしてください。')
        if not video.is_file() or video.suffix.lower() not in VIDEO:
            raise ValueError('背景動画を選んでください。')
        filename = str(data.get('filename', 'mix.mp4')).strip()
        if (not filename or Path(filename).name != filename or '\\' in filename
                or any(ord(c) < 32 for c in filename) or not filename.lower().endswith('.mp4')):
            raise ValueError('出力名は拡張子 .mp4 を付けたファイル名にしてください。')
        directory = inside(self.output_dir, str(data.get('folder', '')))
        output = inside(self.output_dir, str(directory / filename))
        if output.exists():
            raise ValueError('同名のファイルがあります。出力名を変更してください。')
        fade = float(data.get('fade', 0.5))
        with self.lock:
            if self.job['status'] == 'running':
                raise ValueError('すでに書き出し中です。')
            self.cancel = threading.Event()
            self.job = {'status': 'running', 'progress': 0, 'message': '音源を確認しています…'}
            self.worker = threading.Thread(target=self.work, args=(tracks, video, output, fade), daemon=True)
            self.worker.start()
        return self.snapshot()

    def snapshot(self):
        with self.lock:
            return dict(self.job)

    def update(self, **values):
        with self.lock:
            self.job.update(values)

    def work(self, tracks, video, output, fade):
        def progress(phase, fraction):
            percent = (fraction * 45 if phase == 'audio' else 45 + fraction * 54)
            self.update(progress=round(percent, 1), message=(
                '音源をクロスフェードでつないでいます…' if phase == 'audio'
                else 'ループ動画と音声を書き出しています…'))
        try:
            result = engine.render(tracks, video, output, fade, progress, self.cancel)
            chapters = []
            for path, start in zip(tracks, result['starts']):
                seconds = int(start)
                minutes, seconds = divmod(seconds, 60)
                hours, minutes = divmod(minutes, 60)
                stamp = f'{hours}:{minutes:02}:{seconds:02}' if hours else f'{minutes:02}:{seconds:02}'
                title = re.sub(r'^\d+[_\s.-]*', '', path.stem)
                chapters.append(f'{stamp} {title}')
            self.update(status='done', progress=100, message='書き出しが完了しました',
                        path=str(output), duration=result['duration'], chapters='\n'.join(chapters),
                        filename=output.name)
        except engine.Cancelled:
            self.update(status='cancelled', message='書き出しを中止しました', progress=0)
        except Exception as error:
            self.update(status='error', message=str(error) or type(error).__name__)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    @property
    def state(self):
        return self.server.state

    def allowed(self):
        port = self.server.server_port
        hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}
        origin = self.headers.get('Origin')
        if self.headers.get('Host') not in hosts or (origin and origin not in {'http://' + h for h in hosts}):
            self.json({'error': 'この操作はローカルのTubeMaker画面から実行してください。'}, 403)
            return False
        return True

    def json(self, value, status=200):
        data = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.allowed():
            return
        url = urlsplit(self.path)
        try:
            if url.path == '/api/library':
                self.json(self.state.library())
            elif url.path == '/api/paths':
                self.json(self.state.paths())
            elif url.path == '/api/job':
                self.json(self.state.snapshot())
            elif url.path == '/media':
                name = parse_qs(url.query).get('name', [''])[0]
                path = inside(Path(self.state.paths()['input_dir']), name)
                if path.suffix.lower() not in AUDIO | VIDEO:
                    raise ValueError('対応していない素材です。')
                self.file(path)
            elif url.path == '/result':
                job = self.state.snapshot()
                if job['status'] != 'done':
                    self.json({'error': '完成した動画がありません。'}, 404)
                    return
                self.file(Path(job['path']), download='download' in parse_qs(url.query))
            elif url.path in ('/', '/app.js', '/style.css'):
                self.file(ROOT / 'web' / ('index.html' if url.path == '/' else url.path[1:]))
            else:
                self.json({'error': '見つかりません。'}, 404)
        except (ValueError, TypeError) as error:
            self.json({'error': str(error)}, 400)
        except FileNotFoundError:
            self.json({'error': 'ファイルが見つかりません。'}, 404)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        if not self.allowed():
            return
        if self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
            self.json({'error': 'JSON形式で指定してください。'}, 415)
            return
        try:
            length = int(self.headers.get('Content-Length', 0))
            if not 0 < length <= 65536:
                raise ValueError('リクエストのサイズが不正です。')
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError('設定が不正です。')
            if self.path == '/api/render':
                self.json(self.state.start(data), 202)
            elif self.path == '/api/paths':
                self.json(self.state.configure_paths(data))
            elif self.path == '/api/cancel':
                self.state.cancel.set()
                self.json({'ok': True})
            else:
                self.json({'error': '見つかりません。'}, 404)
        except (ValueError, TypeError, OSError) as error:
            self.json({'error': str(error)}, 400)

    def file(self, path, download=False):
        size = path.stat().st_size
        start, end = 0, size - 1
        requested = self.headers.get('Range')
        if requested:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', requested)
            if not match or not any(match.groups()):
                self.send_error(416)
                return
            left, right = match.groups()
            if left:
                start = int(left)
                end = min(int(right), end) if right else end
            else:
                start = max(0, size - int(right))
            if start > end or start >= size:
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{size}')
                self.end_headers()
                return
        with path.open('rb') as file:
            self.send_response(206 if requested else 200)
            self.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
            self.send_header('Content-Length', str(end - start + 1))
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('X-Content-Type-Options', 'nosniff')
            if requested:
                self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            if download:
                self.send_header('Content-Disposition', f"attachment; filename*=UTF-8''{quote(path.name)}")
            self.end_headers()
            file.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = file.read(min(remaining, 256 * 1024))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)


def make_server(root=ROOT, port=8765):
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    server.state = State(Path(root).resolve())
    return server


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='TubeMaker ローカルGUI')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-browser', action='store_true')
    parser.add_argument('--workspace', type=Path, default=ROOT)
    args = parser.parse_args()
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        raise SystemExit('FFmpeg が必要です。Homebrewで brew install ffmpeg を実行してください。')
    try:
        server = make_server(root=args.workspace, port=args.port)
    except OSError as error:
        raise SystemExit(f'起動できません: {error}\n別のポートは --port 8766 で指定できます。')
    address = f'http://127.0.0.1:{server.server_port}'
    print(f'TubeMaker: {address}\n終了するには Ctrl+C', flush=True)
    if not args.no_browser:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.state.cancel.set()
    finally:
        if server.state.worker:
            server.state.worker.join(timeout=8)
        server.server_close()
