import yt_dlp
import json
import re
import sys
import os
import subprocess
import socket
import ipaddress
import urllib.parse
import urllib.request
import urllib.error
from yt_dlp.postprocessor.ffmpeg import FFmpegPostProcessor

MAX_BYTES = 20 * 1024 * 1024


def emit(data):
    sys.stdout.write(json.dumps(data) + '\n')
    sys.stdout.flush()


def estimated_size(info):
    """Best guess of the final file size in bytes, or None if yt-dlp doesn't know."""
    formats = info.get('requested_formats') or [info]
    total = 0
    for f in formats:
        size = f.get('filesize') or f.get('filesize_approx')
        if not size:
            return None
        total += size
    return total


CROP_RATIOS = {'1:1', '4:3', '3:4', '16:9', '9:16', '4:5', '21:9'}


def crop_filter(ratio):
    """Centered crop to ratio (e.g. '16:9'). Square pixels first (some videos are anamorphic),
    and keep even sides because libx264 + yuv420p needs them."""
    w, h = (int(n) for n in ratio.split(':'))
    return ('scale=2*trunc(iw*sar/2):ih,setsar=1,'
            f'crop=2*trunc(min(iw\\,ih*{w}/{h})/2):2*trunc(min(ih\\,iw*{h}/{w})/2)')


def make_phone_compatible(ydl, path, crop=None):
    """Phone WhatsApp only plays H.264 video + AAC audio in mp4 (web is more lenient).
    Re-encode whatever isn't compatible and move the moov atom to the front.
    With crop (e.g. '16:9') the video is always re-encoded, cropped to that ratio from the center."""
    ff = FFmpegPostProcessor(ydl)
    probe = subprocess.run(
        [ff.probe_executable, '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt', '-of', 'json', path],
        capture_output=True, text=True, check=True)
    streams = json.loads(probe.stdout).get('streams', [])
    video = next((s for s in streams if s.get('codec_type') == 'video'), None)
    audio = next((s for s in streams if s.get('codec_type') == 'audio'), None)

    args = ['-map', '0:v:0']
    if not crop and video and video.get('codec_name') == 'h264' and video.get('pix_fmt') == 'yuv420p':
        args += ['-c:v', 'copy']
    else:
        vf = crop_filter(crop) if crop else 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
        args += ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p',
                 '-vf', vf]
    if audio:
        args += ['-map', '0:a:0', '-c:a', 'copy' if audio.get('codec_name') == 'aac' else 'aac']
        if audio.get('codec_name') != 'aac':
            args += ['-b:a', '128k']

    fixed = os.path.splitext(path)[0] + '.wa.mp4'
    try:
        subprocess.run(
            [ff.executable, '-y', '-v', 'error', '-i', path, *args, '-movflags', '+faststart', fixed],
            capture_output=True, text=True, check=True)
    except Exception:
        if os.path.exists(fixed):
            os.remove(fixed)
        raise
    finally:
        if os.path.exists(path):
            os.remove(path)
    return fixed


def extract_audio(ydl, path, mp3=False):
    """Keep only the audio, as AAC in m4a so phone WhatsApp can play it.
    With mp3 (sent as a document) it's an .mp3, so it shows up as an audio file and not as mp4."""
    ff = FFmpegPostProcessor(ydl)
    probe = subprocess.run(
        [ff.probe_executable, '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'json', path],
        capture_output=True, text=True, check=True)
    streams = json.loads(probe.stdout).get('streams', [])
    if not streams:
        os.remove(path)
        raise NoAudioError()
    codec = streams[0].get('codec_name')
    if mp3:
        args = ['-c:a', 'copy'] if codec == 'mp3' else ['-c:a', 'libmp3lame', '-b:a', '192k']
        fixed = os.path.splitext(path)[0] + '.wa.mp3'
    else:
        args = ['-c:a', 'copy'] if codec == 'aac' else ['-c:a', 'aac', '-b:a', '128k']
        args += ['-movflags', '+faststart']
        fixed = os.path.splitext(path)[0] + '.wa.m4a'
    try:
        subprocess.run(
            [ff.executable, '-y', '-v', 'error', '-i', path, '-map', '0:a:0', '-vn', *args, fixed],
            capture_output=True, text=True, check=True)
    except Exception:
        if os.path.exists(fixed):
            os.remove(fixed)
        raise
    finally:
        if os.path.exists(path):
            os.remove(path)
    return fixed


class NoAudioError(Exception):
    pass


ALLOWED_DOMAINS = (
    'youtube.com', 'youtu.be',
    'tiktok.com',
    'instagram.com',
    'twitter.com', 'x.com',
    'facebook.com', 'fb.watch',
    'reddit.com', 'redd.it',
)
MAX_REDIRECTS = 5


def check_allowed_url(url):
    """Raise unless url is http(s), on an allowed domain, and resolves only to public IPs."""
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ('http', 'https'):
        raise ValueError(f'Redirect to disallowed scheme: {url}')
    host = (parsed.hostname or '').lower().rstrip('.')
    if not any(host == d or host.endswith('.' + d) for d in ALLOWED_DOMAINS):
        raise ValueError(f'Redirect to disallowed domain: {host}')
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    for info in socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP):
        if not ipaddress.ip_address(info[4][0]).is_global:
            raise ValueError(f'Redirect to non-public address: {host}')


BROWSER_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1',
}


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # we follow redirects ourselves, one checked hop at a time


def resolve_redirect(url):
    """Follow redirects of share links (e.g. facebook.com/share/v/...) and return the final URL.
    Every hop must stay on an allowed domain and on a public address."""
    opener = urllib.request.build_opener(_NoRedirects)
    for _ in range(MAX_REDIRECTS + 1):
        check_allowed_url(url)
        req = urllib.request.Request(url, headers=BROWSER_HEADERS)
        try:
            with opener.open(req, timeout=15):
                return url  # 2xx: this is the final page
        except urllib.error.HTTPError as err:
            location = err.headers.get('Location')
            err.close()
            if err.code not in (301, 302, 303, 307, 308) or not location:
                # Some sites answer 4xx but still say where to go; otherwise give up
                if location:
                    url = urllib.parse.urljoin(url, location)
                    continue
                raise
            url = urllib.parse.urljoin(url, location)
    raise ValueError('Too many redirects')


def extract_info(ydl, url):
    try:
        return ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as err:
        if 'No suitable extractor' not in str(err):
            raise
        try:
            final_url = resolve_redirect(url)
        except Exception as redirect_err:
            raise err from redirect_err
        if final_url == url:
            raise
        return ydl.extract_info(final_url, download=False)


ERROR_KINDS = (
    ('bot_check', ("confirm you're not a bot", 'confirm you are not a bot')),
    ('login_required', (
        'login required', 'log in', 'login', 'sign in', 'cookies', 'authentication',
        'private', 'age-restricted', 'age restricted', 'inappropriate for some users',
        'members-only', 'members only', 'join this channel', 'not authorized',
        'registered users', 'followers',
    )),
    ('unavailable', (
        'video unavailable', 'has been removed', 'no longer available', 'does not exist',
        'not available', 'http error 404', "content isn't available", 'no video formats found',
        'there is no video', 'unsupported url',
    )),
)


def classify_error(message):
    text = message.lower()
    for kind, words in ERROR_KINDS:
        if any(word in text for word in words):
            return kind
    return 'failed'


class _Logger:
    """Receives yt-dlp's messages instead of the console, so we can tell when it
    skipped the download because the file was over max_filesize."""

    def __init__(self):
        self.too_large_size = None

    def debug(self, msg):
        match = re.search(r'larger than max-filesize \((\d+) bytes', msg)
        if match:
            self.too_large_size = int(match.group(1))

    def info(self, msg):
        self.debug(msg)

    def warning(self, msg):
        pass

    def error(self, msg):
        sys.stderr.write(msg + '\n')


def save_video(url, outputname, crop=None, audio_only=False, mp3=False):
    script_dir = os.path.dirname(os.path.abspath(__file__))
    output_template = os.path.join(script_dir, '..', 'datafiles', 'temp', 'videos', f'{outputname}.%(ext)s')
    logger = _Logger()
    ydl_opts = {
        'quiet': True,
        'no_warnings': True,
        'noprogress': True,
        'noplaylist': True,
        'outtmpl': output_template,
        'format': ('ba[acodec^=mp4a]/ba/b' if audio_only else
                   'bv*[vcodec^=avc1]+ba[acodec^=mp4a]/b[vcodec^=avc1][acodec^=mp4a]/bestvideo+bestaudio/best'),
        'format_sort': [f'filesize:{MAX_BYTES // (1024 * 1024)}M'],
        'merge_output_format': 'mp4',
        'max_filesize': MAX_BYTES,
        'allowed_extractors': ['default', '-generic'],
        'socket_timeout': 30,
        'logger': logger,
    }

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        try:
            info = extract_info(ydl, url)
        except yt_dlp.utils.DownloadError as err:
            emit({'error': classify_error(str(err)), 'detail': str(err)[:300]})
            sys.exit(2)

        size = estimated_size(info)
        if size is not None and size > MAX_BYTES:
            emit({'error': 'too_large', 'size': size})
            sys.exit(3)

        try:
            info = ydl.process_ie_result(info, download=True)
        except yt_dlp.utils.DownloadError as err:
            emit({'error': classify_error(str(err)), 'detail': str(err)[:300]})
            sys.exit(2)

        downloads = info.get('requested_downloads') or []
        path = downloads[0].get('filepath') if downloads else None
        if not path or not os.path.exists(path):
            if logger.too_large_size is not None:
                emit({'error': 'too_large', 'size': logger.too_large_size})
                sys.exit(3)
            emit({'error': 'no_file'})
            sys.exit(4)

        if audio_only:
            try:
                path = extract_audio(ydl, path, mp3)
            except NoAudioError:
                emit({'error': 'no_audio'})
                sys.exit(5)
        else:
            path = make_phone_compatible(ydl, path, crop)

        emit({'path': path, 'title': info.get('title')})
        sys.exit(0)


if len(sys.argv) < 3:
    print("Uso: python savevideo.py <url> <outputname> [1:1|4:3|3:4|16:9|9:16|4:5|21:9] [--audio [--mp3]]")
    sys.exit(1)

extra_args = sys.argv[3:]
audio_only_arg = '--audio' in extra_args
mp3_arg = '--mp3' in extra_args
crop_args = [a for a in extra_args if a not in ('--audio', '--mp3')]
crop_arg = crop_args[0] if crop_args else None
if crop_arg is not None and (crop_arg not in CROP_RATIOS or audio_only_arg or len(crop_args) > 1):
    emit({'error': 'bad_args', 'detail': ' '.join(extra_args)})
    sys.exit(1)

save_video(sys.argv[1], sys.argv[2], crop_arg, audio_only_arg, mp3_arg)
