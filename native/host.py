"""Chrome native messaging adapter for one resumable yt-dlp download."""

import contextlib
import json
import os
from pathlib import Path
import re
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
    if not 0 < size <= 32768:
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


def inspect_video(request):
    from yt_dlp import YoutubeDL

    with YoutubeDL({"quiet": True, "noplaylist": True, "playlistend": 1, "socket_timeout": 15}) as downloader:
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
        "type": "video", "title": str(info.get("title") or "Video")[:200], "videoId": info["id"],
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
    saved = []

    def progress(event):
        nonlocal last_update
        if paused.is_set():
            raise DownloadCancelled("Paused")
        now = time.monotonic()
        if now - last_update > 0.6:
            last_update = now
            count = event.get("downloaded_bytes") or 0
            report(type="progress", message=f"Downloaded {count / 1024 ** 2:.1f} MB of the current track.",
                   bytes=count, total=event.get("total_bytes") or event.get("total_bytes_estimate"))

    def filter_video(info, *, incomplete):
        if paused.is_set():
            raise DownloadCancelled("Paused")
        if info.get("is_live"):
            return "A completed video is required."
        if request.get("videoId") and not incomplete and info.get("id") != request["videoId"]:
            raise ValueError("The page now points to a different video. Scan it again.")
        return None

    directory.mkdir(parents=True, exist_ok=True)
    options = {
        "paths": {"home": str(directory)},
        "outtmpl": "%(title).100B [%(id).60B] [" + job_id + "].%(ext)s",
        "quiet": True, "noprogress": True, "noplaylist": True, "playlistend": 1,
        "overwrites": False, "continuedl": True, "skip_unavailable_fragments": False,
        "windowsfilenames": True, "socket_timeout": 20, "match_filter": filter_video,
        "progress_hooks": [progress], "post_hooks": [saved.append],
    }
    if request.get("formatId"):
        if not re.fullmatch(r"[\w.:-]+(?:\+[\w.:-]+)*", request["formatId"]):
            raise ValueError("Invalid video format.")
        options["format"] = request["formatId"]
    report(type="progress", message="Finding video and audio formats…")
    try:
        with YoutubeDL(options) as downloader:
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

    try:
        request = read_message(reader)
        if request is None:
            return
        with contextlib.redirect_stdout(sys.stderr):
            if request.get("action") == "inspect":
                report(**inspect_video(request))
            elif request.get("action") == "download":
                threading.Thread(target=listen, daemon=True).start()
                download(request, Path.home() / "Downloads" / "VidEO", paused, report)
            else:
                raise ValueError("Unrecognized VidEO request.")
    except Exception as error:
        message = re.sub(r"\x1b\[[0-9;]*m", "", str(error))[:1000]
        report(type="error", message=message)


if __name__ == "__main__":
    main()
