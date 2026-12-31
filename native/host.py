"""Chrome native messaging adapter for one resumable yt-dlp download."""

import contextlib
from http.cookiejar import Cookie, DefaultCookiePolicy
import json
import os
from pathlib import Path
import re
import shutil
import struct
import sys
import threading
import time
from urllib.parse import urlsplit
from uuid import UUID


def read_message(stream):
    header = stream.read(4)
    if not header:
        return None
    size, = struct.unpack("=I", header)
    if not 0 < size <= 256 * 1024:
        raise ValueError("Invalid message length.")
    body = bytearray()
    while len(body) < size:
        chunk = stream.read(size - len(body))
        if not chunk:
            raise ValueError("Incomplete request.")
        body.extend(chunk)
    return json.loads(body)


def send(stream, **message):
    data = json.dumps(message, ensure_ascii=True).encode("utf-8")
    stream.write(struct.pack("=I", len(data)) + data)
    stream.flush()


def source_url(request):
    url = request["url"]
    parsed = urlsplit(url)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username
            or parsed.password or len(url) > 8192):
        raise ValueError("Choose an HTTP or HTTPS video address.")
    return url


def auth_required(message):
    if re.search(r"not a bot|not a robot|captcha|cloudflare|anti.bot|challenge", message, re.I):
        return False
    return bool(re.search(r"login required|log.in required|authentication (?:is )?required|requires? (?:you to |a )?(?:log ?in|sign.in|authentication)|"
                          r"(?:log|sign)[ -]?in (?:to|is required)|only available (?:to|for) (?:registered|logged.in)|"
                          r"http error 401|(?:use|pass|provide) .{0,60}--cookies(?:-from-browser)?", message, re.I))


def protect_cookie_arguments(event, args):
    # yt-dlp may delegate an unsupported HLS transfer to FFmpeg even with its native downloader selected.
    if event != "subprocess.Popen":
        return
    argv = args[1]
    command = argv if isinstance(argv, str) else " ".join(os.fsdecode(arg) for arg in argv)
    if re.search(r'(?:^|[\s"])(?:-cookies|--cookies?|--load-cookies)(?=[=\s"]|$)|\bCookie:\s*\S', command, re.I):
        raise ValueError("This format requires passing cookies to an external downloader.")


def cookie_options(request):
    # The urllib transport applies the strict host-only policy on each redirect.
    return {"cachedir": False, "external_downloader": {"default": "native"},
            "compat_opts": {"prefer-legacy-http-handler"}} if "cookies" in request else {}


def add_site_cookies(downloader, request):
    if "cookies" not in request:
        return
    origin = urlsplit(source_url(request))
    if origin.scheme != "https" and origin.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("Cookie retry requires HTTPS.")
    cookies = request["cookies"]
    if not isinstance(cookies, list) or len(cookies) > 512:
        raise ValueError("Invalid site cookie data.")
    jar = downloader.cookiejar
    jar.set_policy(DefaultCookiePolicy(strict_ns_domain=DefaultCookiePolicy.DomainStrictNonDomain))
    host = "[" + origin.hostname + "]" if ":" in origin.hostname else origin.hostname
    if "." not in host:
        host += ".local"
    for c in cookies:
        name, value, path = c["name"], c["value"], c["path"]
        if not name or any(ch in name for ch in "=;") or ";" in value or not path.startswith("/") or any(
                ord(ch) < 32 or ord(ch) == 127 for ch in name + value + path):
            raise ValueError("Invalid site cookie data.")
        expires = c.get("expires")
        jar.set_cookie(Cookie(0, name, value, None, False, host, False, False, path, True,
                              origin.scheme == "https" or bool(c.get("secure")), expires, expires is None, None, None, {}))


def setup_status():
    try:
        from yt_dlp.version import __version__
    except ImportError:
        __version__ = None
    return {"type": "setup", "ytDlp": __version__, "ffmpeg": bool(shutil.which("ffmpeg")),
            "ffprobe": bool(shutil.which("ffprobe"))}


def track_summary(track, duration):
    size = track.get("filesize") or track.get("filesize_approx") or (track.get("tbr") or 0) * 125 * (duration or 0)
    return {"formatId": track.get("format_id"), "ext": track.get("ext"), "height": track.get("height"),
            "bitrate": (track.get("tbr") or 0) * 1000, "language": track.get("language") or "",
            "size": round(size), "estimated": bool(size and not track.get("filesize"))}


def format_catalog(info, duration):
    formats = [f for f in reversed(info.get("formats") or [info]) if not f.get("has_drm")
               and f.get("ext") not in ("mhtml", "images") and re.fullmatch(r"[\w.:-]{1,100}", f.get("format_id") or "")]
    video, audio, sources = [], [], set()
    for f in formats:
        summary = track_summary(f, duration)
        if f.get("vcodec") == "none":
            if f.get("acodec") != "none" and len(audio) < 120:
                audio.append(summary)
            continue
        if len(video) >= 120:
            continue
        video.append({**summary, "videoOnly": f.get("acodec") == "none", "fps": f.get("fps"),
                      "codec": (f.get("vcodec") or "").split(".")[0]})
        for url in (f.get("url"), f.get("manifest_url")):
            if isinstance(url, str) and url.startswith(("http://", "https://")):
                sources.add(url)
    # Compare against browser media without copying signed CDN URLs into every quality.
    from hashlib import sha256
    captions = []
    for key in ("subtitles", "automatic_captions"):
        for lang, entries in (info.get(key) or {}).items():
            if (entries and lang != "live_chat" and re.fullmatch(r"[\w.-]{1,64}", lang)
                    and len(captions) < 500):
                captions.append({"language": lang, "automatic": key == "automatic_captions"})
    tracks = info.get("requested_formats") or [info]
    return {"formats": video, "audio": audio, "captions": captions,
            "defaultVideo": tracks[0].get("format_id"),
            "defaultAudio": next((f.get("format_id") for f in tracks if f.get("vcodec") == "none"), None),
            "sourceHashes": [sha256(url.encode()).hexdigest() for url in sorted(sources)]}


def inspect_video(request):
    from yt_dlp import YoutubeDL

    with YoutubeDL({"quiet": True, "noplaylist": True, "playlistend": 1, "socket_timeout": 15,
                    **cookie_options(request)}) as downloader:
        add_site_cookies(downloader, request)
        info = downloader.extract_info(source_url(request), download=False)
    while info and info.get("entries") is not None:
        info = next((entry for entry in info["entries"] if entry), None)
    if not info or info.get("is_live") or info.get("has_drm") or info.get("vcodec") == "none":
        raise ValueError("yt-dlp found no downloadable, completed video.")
    tracks = info.get("requested_formats") or [info]
    duration = info.get("duration")
    if not duration:
        for track in tracks:
            fragments = track.get("fragments")
            if not isinstance(fragments, list) or not fragments:
                continue
            if track.get("protocol") == "http_dash_segments" and fragments[0].get("duration") is None:
                fragments = fragments[1:]  # DASH initialization segment
            if fragments and all(f.get("duration") for f in fragments):
                duration = sum(f["duration"] for f in fragments)
                break
    sizes = [track.get("filesize") or track.get("filesize_approx")
             or (duration or 0) * (track.get("tbr") or 0) * 1000 / 8 for track in tracks]
    selected = info.get("format_id") or ""
    return {
        **format_catalog(info, duration), "type": "video", "title": str(info.get("title") or "Video")[:200], "videoId": info["id"],
        "formatId": selected if re.fullmatch(r"[\w.:-]+(?:\+[\w.:-]+)*", selected) else "",
        "duration": duration, "height": info.get("height"), "ext": info.get("ext"),
        "size": sum(sizes) if all(sizes) else 0,
        "estimated": len(tracks) > 1 or not info.get("filesize"),
        "directUrl": info.get("url") if len(tracks) == 1 and info.get("protocol") in ("http", "https") else None,
    }


def download(request, directory, paused, report):
    from yt_dlp import YoutubeDL
    from yt_dlp.utils import DownloadCancelled

    job_id = str(UUID(request["id"]))
    url = source_url(request)

    last_update = 0
    last_track = None
    saved = []

    def progress(event):
        nonlocal last_update, last_track
        if paused.is_set():
            raise DownloadCancelled("Paused")
        now = time.monotonic()
        info = event.get("info_dict") or {}
        stage = "audio" if info.get("vcodec") == "none" else "video"
        track = (stage, info.get("format_id"))
        if now - last_update > 0.6 or last_track != track or event.get("status") == "finished":
            last_track = track
            last_update = now
            count = event.get("downloaded_bytes") or 0
            report(type="progress", message=f"Downloaded {count / 1024 ** 2:.1f} MB of the current track.",
                   stage=stage, bytes=count, total=event.get("total_bytes") or event.get("total_bytes_estimate"),
                   speed=event.get("speed"), eta=event.get("eta"))

    def postprocess(event):
        if event.get("status") != "started":
            return
        if paused.is_set():
            raise DownloadCancelled("Paused")
        merging = event.get("postprocessor") == "Merger"
        report(type="progress", stage="merging" if merging else "processing",
               message="Merging video and audio…" if merging else "Finishing the media file…")

    def filter_video(info, *, incomplete):
        if paused.is_set():
            raise DownloadCancelled("Paused")
        if info.get("is_live"):
            return "A completed video is required."
        if request.get("videoId") and not incomplete and info.get("id") != request["videoId"]:
            raise ValueError("The page now points to a different video. Scan it again.")
        if not incomplete and caption:
            tracks = info.get("automatic_captions" if caption.get("automatic") else "subtitles") or {}
            if not tracks.get(caption["language"]):
                raise ValueError("The selected caption track is no longer available. Look up the video again.")
        return None

    caption = request.get("caption")
    if caption and (not isinstance(caption, dict) or not re.fullmatch(r"[\w.-]{1,64}", caption.get("language", ""))):
        raise ValueError("Invalid caption track.")
    legacy = directory / "VidEO"
    if legacy.is_dir():
        for part in legacy.glob("*[" + job_id + "]*"):
            destination = directory / part.name
            if not destination.exists():
                part.replace(destination)
    directory.mkdir(parents=True, exist_ok=True)
    options = {
        "paths": {"home": str(directory)},
        "outtmpl": "%(title).100B [%(id).60B] [" + job_id + "].%(ext)s",
        "quiet": True, "noprogress": True, "noplaylist": True, "playlistend": 1,
        "overwrites": False, "continuedl": True, "skip_unavailable_fragments": False,
        "windowsfilenames": True, "socket_timeout": 20, "match_filter": filter_video,
        "progress_hooks": [progress], "postprocessor_hooks": [postprocess], "post_hooks": [saved.append],
    }
    if caption:
        options.update(writesubtitles=not caption.get("automatic"), writeautomaticsub=bool(caption.get("automatic")),
                       subtitleslangs=[re.escape(caption["language"])], subtitlesformat="vtt/best")
    options.update(cookie_options(request))
    if request.get("action") == "downloadVariant":
        def selected_variant(ctx):
            formats = ctx["formats"]
            video = next((f for f in reversed(formats) if f.get("url") == request["variantUrl"]
                          and f.get("vcodec") != "none"), None)
            if not video:
                raise ValueError("The selected video quality is unavailable. Scan the page again.")
            audio_urls = request.get("audioUrls") or []
            if not audio_urls:
                yield video
                return
            audio = next((f for f in reversed(formats) if f.get("url") in audio_urls and f.get("vcodec") == "none"), None)
            if not audio:
                raise ValueError("The selected quality's audio is unavailable.")
            yield {"format_id": video["format_id"] + "+" + audio["format_id"],
                   "ext": video["ext"], "requested_formats": [video, audio],
                   "protocol": video["protocol"] + "+" + audio["protocol"]}
        options["format"] = selected_variant
    elif request.get("formatId"):
        if not re.fullmatch(r"[\w.:-]+(?:\+[\w.:-]+)*", request["formatId"]):
            raise ValueError("Invalid video format.")
        options["format"] = request["formatId"]
    report(type="progress", stage="extracting", message="Finding video and audio formats…")
    try:
        with YoutubeDL(options) as downloader:
            add_site_cookies(downloader, request)
            downloader.extract_info(url, download=True)
    except DownloadCancelled:
        if paused.is_set():
            report(type="paused")
            return
        raise
    if not saved:
        raise ValueError("No completed, downloadable video was found.")
    report(type="done", filename=str(Path(saved[-1]).resolve()))


def main():
    if os.name == "nt":
        import msvcrt
        for stream in (sys.stdin, sys.stdout):
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
    # Unbuffered input also lets the pause listener exit cleanly when Chrome closes the pipe.
    reader = os.fdopen(os.dup(sys.stdin.fileno()), "rb", buffering=0)
    output = sys.stdout.buffer
    paused = threading.Event()

    def listen():
        try:
            message = read_message(reader)
            if message is None or message.get("action") == "pause":
                paused.set()
        except (OSError, ValueError):
            paused.set()

    def report(**fields):
        send(output, **fields)

    request = {}
    try:
        request = read_message(reader)
        if request is None:
            return
        with contextlib.ExitStack() as stack:
            if "cookies" in request:
                sys.addaudithook(protect_cookie_arguments)
                stack.enter_context(contextlib.redirect_stderr(stack.enter_context(open(os.devnull, "w"))))
            stack.enter_context(contextlib.redirect_stdout(sys.stderr))
            if request.get("action") == "setup":
                report(**setup_status())
            elif request.get("action") == "inspect":
                report(**inspect_video(request))
            elif request.get("action") in ("download", "downloadVariant"):
                threading.Thread(target=listen, daemon=True).start()
                download(request, Path.home() / "Downloads", paused, report)
            else:
                raise ValueError("Unrecognized Quarry request.")
    except Exception as error:
        message = re.sub(r"\x1b\[[0-9;]*m", "", str(error))[:1000]
        if auth_required(str(error)):
            report(type="auth_required", message="yt-dlp requires a signed-in session for this video.")
        elif request and "cookies" in request:
            report(type="error", message="yt-dlp could not finish the signed-in request. Check that the video plays in Chrome.")
        else:
            report(type="error", message=message)


if __name__ == "__main__":
    main()
