"""Local, lossless audio assembly followed by MP4 muxing."""
from functools import lru_cache
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
import threading


class Cancelled(Exception):
    pass


@lru_cache(maxsize=256)
def _probe(path, size, modified):
    data = json.loads(subprocess.check_output(
        ['ffprobe', '-v', 'error', '-show_format', '-show_streams', '-of', 'json', path],
        stderr=subprocess.PIPE, timeout=30))
    streams = data['streams']
    audio = next((s for s in streams if s['codec_type'] == 'audio'), None)
    video = next((s for s in streams if s['codec_type'] == 'video'
                  and not s.get('disposition', {}).get('attached_pic')), None)
    duration = float(data['format'].get('duration', 0))
    # MP3 container durations include encoder delay/padding. Decoded sample counts
    # give accurate track starts and the same duration used by the audio filters.
    if audio and not video and audio['codec_name'] == 'mp3':
        frames = subprocess.check_output(
            ['ffprobe', '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'frame=nb_samples', '-of', 'csv=p=0', path],
            stderr=subprocess.PIPE, timeout=120).decode()
        duration = sum(int(line.strip()) for line in frames.splitlines()
                       if line.strip().isdigit()) / int(audio['sample_rate'])
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError(f'長さを取得できません: {Path(path).name}')
    return {'duration': duration, 'audio': audio, 'video': video}


def probe(path):
    path = Path(path).resolve()
    stat = path.stat()
    return _probe(str(path), stat.st_size, stat.st_mtime_ns)


def _run(args, duration, phase, progress, cancel):
    if cancel.is_set():
        raise Cancelled()
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen(
            ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin',
             '-progress', 'pipe:1', '-nostats', *args],
            stdout=subprocess.PIPE, stderr=errors, text=True)
        done = threading.Event()

        def watch_cancel():
            while not done.wait(0.1):
                if cancel.is_set() and process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                    return

        watcher = threading.Thread(target=watch_cancel, daemon=True)
        watcher.start()
        try:
            progress(phase, 0)
            for line in process.stdout:
                key, _, value = line.strip().partition('=')
                if key == 'out_time_us' and value.lstrip('-').isdigit():
                    progress(phase, max(0, min(1, int(value) / 1_000_000 / duration)))
            process.wait()
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            process.stdout.close()
            done.set()
            watcher.join()
        if cancel.is_set():
            raise Cancelled()
        if process.returncode:
            errors.seek(0)
            raise RuntimeError(errors.read().decode(errors='replace')[-6000:])
        progress(phase, 1)


def render(tracks, video, output, fade=0.5, progress=None, cancel=None):
    tracks = [Path(p).resolve() for p in tracks]
    video, output = Path(video).resolve(), Path(output).resolve()
    cancel = cancel or threading.Event()
    progress = progress or (lambda phase, fraction: None)
    if cancel.is_set():
        raise Cancelled()
    if output.exists():
        raise FileExistsError('同名のファイルがあります。出力名を変更してください。')
    if not tracks:
        raise ValueError('音源を1曲以上選んでください。')
    fade = float(fade)
    if not math.isfinite(fade) or fade < 0:
        raise ValueError('クロスフェードは0秒以上の数値にしてください。')
    infos = [probe(p) for p in tracks]
    if any(not info['audio'] for info in infos):
        raise ValueError('音声のないファイルが含まれています。')
    durations = [info['duration'] for info in infos]
    for i, duration in enumerate(durations):
        overlaps = int(i > 0) + int(i < len(tracks) - 1)
        if overlaps and fade * overlaps >= duration:
            raise ValueError(f'クロスフェードが長すぎます: {tracks[i].name}')
    video_info = probe(video)['video']
    if not video_info:
        raise ValueError('背景用の動画を選んでください。')
    starts = [0]
    for duration in durations[:-1]:
        starts.append(round(starts[-1] + duration - fade, 6))
    expected = sum(durations) - fade * (len(tracks) - 1)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.tubemaker-', dir=output.parent) as work:
        work = Path(work)
        audio = work / 'mix.wav'
        args, filters = [], []
        for i, track in enumerate(tracks):
            args += ['-i', str(track)]
            filters.append(f'[{i}:a:0]aresample=48000,aformat=sample_fmts=fltp:'
                           f'channel_layouts=stereo,asetpts=PTS-STARTPTS[a{i}]')
        last = 'a0'
        for i in range(1, len(tracks)):
            operation = (f'acrossfade=d={fade}:c1=tri:c2=tri' if fade
                         else 'concat=n=2:v=0:a=1')
            filters.append(f'[{last}][a{i}]{operation}[mix{i}]')
            last = f'mix{i}'
        args += ['-filter_complex', ';'.join(filters), '-map', f'[{last}]',
                 '-c:a', 'pcm_s16le', str(audio)]
        _run(args, expected, 'audio', progress, cancel)
        duration = probe(audio)['duration']
        temporary_output = work / 'video.mp4'
        args = ['-stream_loop', '-1', '-i', str(video), '-i', str(audio),
                '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '-1']
        if video_info['codec_name'] == 'h264' and video_info.get('pix_fmt') == 'yuv420p':
            args += ['-c:v', 'copy']
        else:
            args += ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18',
                     '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p']
        args += ['-c:a', 'aac', '-b:a', '320k', '-ar', '48000',
                 '-t', str(duration), '-movflags', '+faststart', str(temporary_output)]
        _run(args, duration, 'video', progress, cancel)
        if cancel.is_set():
            raise Cancelled()
        # Atomic publication without overwriting an existing output.
        os.link(temporary_output, output)
    return {'duration': duration, 'starts': starts, 'path': str(output)}
