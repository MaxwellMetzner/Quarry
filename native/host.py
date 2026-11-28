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


def download(request, directory, paused, report):
    from yt_dlp import YoutubeDL
    from yt_dlp.utils import DownloadCancelled

    job_id = str(UUID(request["id"]))
    url = request["url"]
    parsed = urlsplit(url)
    if (request.get("action") != "download" or parsed.scheme not in ("http", "https")
            or not parsed.hostname or parsed.username or parsed.password or len(url) > 8192):
        raise ValueError("Choose an HTTP or HTTPS video address.")

    last_update = 0
    saved = []

    def progress(event):
        nonlocal last_update
        if paused.is_set():
            raise DownloadCancelled("Paused")
        now = time.monotonic()
        if now - last_update > 0.6:
            last_update = now
            size = event.get("downloaded_bytes", 0) / (1024 ** 2)
            report(type="progress", message=f"Downloaded {size:.1f} MB of the current track.")

    def filter_video(info, *, incomplete):
        if paused.is_set():
            raise DownloadCancelled("Paused")
        if info.get("is_live"):
            return "A completed video is required."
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
        threading.Thread(target=listen, daemon=True).start()
        with contextlib.redirect_stdout(sys.stderr):
            download(request, Path.home() / "Downloads" / "VidEO", paused, report)
    except Exception as error:
        message = re.sub(r"\x1b\[[0-9;]*m", "", str(error))[:1000]
        report(type="error", message=message)


if __name__ == "__main__":
    main()
