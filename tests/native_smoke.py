"""Exercise the native messaging protocol, including a real yt-dlp Range resume."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import runpy
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import urlopen
from uuid import uuid4


def main():
    os.environ["NO_PROXY"] = "127.0.0.1,localhost"
    host = Path(__file__).resolve().parents[1] / "native" / "host.py"
    adapter = runpy.run_path(str(host))
    assert adapter["auth_required"]("Sign in to view this video")
    assert not adapter["auth_required"]("HTTP Error 403: Forbidden")
    assert not adapter["auth_required"]("Sign in to confirm you're not a bot. Use --cookies-from-browser")
    try:
        adapter["protect_cookie_arguments"]("subprocess.Popen", ("ffmpeg", ["ffmpeg", "-cookies", "test"], None, None))
    except ValueError:
        pass
    else:
        raise AssertionError("External downloader cookie arguments must be rejected")
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        media = root / "test.mp4"
        subprocess.run([os.environ.get("FFMPEG", "ffmpeg"), "-loglevel", "error", "-f", "lavfi", "-i",
                        "testsrc2=size=320x180:rate=15", "-t", "2", "-c:v", "libx264", str(media)], check=True)
        data = media.read_bytes() + struct.pack(">I4s", 4 * 1024**2 + 8, b"free") + bytes(4 * 1024**2)
        media_dir = root / "dash"
        media_dir.mkdir()
        ffmpeg = shutil.which(os.environ.get("FFMPEG", "ffmpeg"))
        subprocess.run([ffmpeg, "-loglevel", "error", "-i", str(media), "-f", "lavfi", "-i", "sine=frequency=330",
                        "-t", "2", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-f", "dash",
                        "manifest.mpd"], cwd=media_dir, check=True)
        def hls(label, args):
            subprocess.run([ffmpeg, "-loglevel", "error", *args, "-t", "2", "-f", "hls", "-hls_time", "1",
                            "-hls_segment_filename", label + "%d.ts", label + ".m3u8"], cwd=media_dir, check=True)
        hls("low", ["-i", str(media), "-vf", "scale=160:90", "-an", "-c:v", "libx264"])
        hls("high", ["-i", str(media), "-an", "-c:v", "copy"])
        hls("audio", ["-f", "lavfi", "-i", "sine=frequency=300", "-c:a", "aac"])
        hls("spanish", ["-f", "lavfi", "-i", "sine=frequency=880", "-c:a", "aac"])
        captions = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nFixture caption\n"
        (media_dir / "french.vtt").write_text(captions, encoding="utf-8")
        (media_dir / "master.m3u8").write_text(
            '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio.m3u8"\n'
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Spanish",LANGUAGE="es",URI="spanish.m3u8"\n'
            '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="fr",NAME="French",URI="french.vtt"\n'
            '#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180,CODECS="avc1.42e01e,mp4a.40.2",AUDIO="a",SUBTITLES="subs"\nhigh.m3u8\n'
            '#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=160x90,CODECS="avc1.42e01e,mp4a.40.2",AUDIO="a",SUBTITLES="subs"\nlow.m3u8\n')
        binary_dir = root / "bin"
        binary_dir.mkdir()
        shutil.copy2(ffmpeg, binary_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg"))
        ranges, accessed, stages = [], [], []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                accessed.append(self.path)
                if self.path == "/signed.mp4" and self.headers.get("Cookie") != "session=fixture":
                    self.send_error(401)
                    return
                if self.path == "/signed.mp4":
                    self.send_response(302)
                    self.send_header("Location", f"http://localhost:{self.server.server_port}/authorized.mp4")
                    self.end_headers()
                    return
                if self.path == "/authorized.mp4" and self.headers.get("Cookie"):
                    self.send_error(400)
                    return
                if self.path.startswith("/dash/"):
                    file = media_dir / Path(self.path).name
                    if not file.exists():
                        self.send_error(404)
                        return
                    body = file.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/dash+xml" if file.suffix == ".mpd" else "application/vnd.apple.mpegurl" if file.suffix == ".m3u8" else "application/octet-stream")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                header = self.headers.get("Range")
                start = int(header.split("=")[1].split("-")[0]) if header else 0
                ranges.append(start)
                self.send_response(206 if header else 200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(data) - start))
                self.send_header("Accept-Ranges", "bytes")
                if header:
                    self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
                self.end_headers()
                try:
                    for offset in range(start, len(data), 32768):
                        self.wfile.write(data[offset:offset + 32768])
                        time.sleep(.012)
                except OSError:
                    pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        request = {"action": "download", "id": str(uuid4()), "url": f"http://127.0.0.1:{server.server_port}/test.mp4"}

        def run(pause, allow_auth=False, fallback=False):
            env = dict(os.environ, USERPROFILE=temp, HOME=temp, LOCALAPPDATA=str(root / "AppData"),
                       XDG_CACHE_HOME=str(root / "cache"), NO_PROXY="127.0.0.1,localhost",
                       PATH=str(binary_dir) + os.pathsep + os.environ["PATH"])
            proc = subprocess.Popen([sys.executable, "-u", str(host)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)

            def send(fields):
                message = json.dumps(fields).encode()
                proc.stdin.write(struct.pack("=I", len(message)) + message)
                proc.stdin.flush()

            saved = None
            try:
                send(request)
                while True:
                    header = proc.stdout.read(4)
                    assert len(header) == 4, "Host exited without a terminal message"
                    length, = struct.unpack("=I", header)
                    message = json.loads(proc.stdout.read(length))
                    assert message["type"] != "error", message
                    if message["type"] == "auth_required":
                        assert allow_auth, message
                        return message
                    if message["type"] == "progress":
                        stages.append(message.get("stage"))
                    if message["type"] == "ready":
                        assert all(request["id"] not in f["name"] for f in message["files"])
                        if fallback:
                            send({"action": "fallback"})
                            continue
                        # Stand in for chrome.downloads fetching the loopback URL.
                        downloads = root / "Downloads"
                        downloads.mkdir(exist_ok=True)
                        saved = []
                        for f in message["files"]:
                            assert urlsplit(f["url"]).hostname == "127.0.0.1"
                            forged = f["url"].replace(urlsplit(f["url"]).path.split("/")[1], "wrong-token")
                            try:
                                urlopen(forged, timeout=10)
                            except HTTPError as error:
                                assert error.code == 404
                            else:
                                raise AssertionError("Delivery must require the one-time token")
                            target = downloads / f["name"]
                            with urlopen(f["url"], timeout=30) as response:
                                target.write_bytes(response.read())
                            assert target.stat().st_size == f["size"]
                            saved.append(target)
                        send({"action": "delivered"})
                        continue
                    if message["type"] == "done":
                        if saved:
                            message["filename"] = str(saved[0])
                        assert not any((root / "AppData" / "Quarry" / "Staging").glob(request["id"])), "Staging was not cleaned up"
                        return message
                    if message["type"] in ("paused", "video", "setup", "discarded"):
                        return message
                    if pause and message["message"].startswith("Downloaded"):
                        time.sleep(.12)
                        send({"action": "pause"})
                        pause = False
            finally:
                proc.stdin.close()
                proc.wait(timeout=10)
                proc.stdout.close()

        try:
            setup_request = request
            request = {"action": "setup"}
            setup = run(False)
            assert setup["ytDlp"] and setup["ffmpeg"]
            request = setup_request
            assert run(True)["type"] == "paused"
            done = run(False)
            assert done["type"] == "done"
            assert Path(done["filename"]).parent == root / "Downloads"
            assert Path(done["filename"]).read_bytes() == data
            assert any(start > 0 for start in ranges), "Expected yt-dlp to resume from a saved byte offset"
            print("Passed native protocol, yt-dlp pause, HTTP Range resume, and output byte comparison")
            request.update(id=str(uuid4()), url=f"http://127.0.0.1:{server.server_port}/dash/manifest.mpd")
            request["action"] = "inspect"
            count = len(list((root / "Downloads").iterdir()))
            preview = run(False)
            assert preview["type"] == "video" and preview["height"] == 180 and preview["duration"] > 0
            assert preview["formatId"] and preview["videoId"]
            assert count == len(list((root / "Downloads").iterdir()))
            request.update(action="download", formatId=preview["formatId"], videoId=preview["videoId"])
            result = run(False)
            subprocess.run([ffmpeg, "-loglevel", "error", "-i", result["filename"], "-map", "0:v:0", "-map", "0:a:0",
                            "-f", "null", "-"], check=True)
            print("Passed DASH extraction and FFmpeg merge with decodable video and audio")
            base = f"http://127.0.0.1:{server.server_port}"
            request = dict(action="downloadVariant", id=str(uuid4()), url=base + "/dash/master.m3u8",
                           variantUrl=base + "/dash/low.m3u8", audioUrls=[base + "/dash/audio.m3u8"])
            selected = run(False)
            decoded = subprocess.run([ffmpeg, "-i", selected["filename"], "-map", "0:v", "-map", "0:a", "-f", "null", "-"],
                                     check=True, capture_output=True).stderr
            assert b"160x90" in decoded and b"Audio:" in decoded
            print("Passed selected HLS quality and separate audio through the real yt-dlp helper")
            request = dict(action="inspect", url=base + "/dash/master.m3u8")
            choices = run(False)
            low = next(v for v in choices["formats"] if v["height"] == 90)
            spanish = next(a for a in choices["audio"] if a["language"] == "es")
            french = next(c for c in choices["captions"] if c["language"] == "fr")
            assert low["videoOnly"] and not french["automatic"]
            request.update(action="download", id=str(uuid4()), videoId=choices["videoId"],
                           formatId=low["formatId"] + "+" + spanish["formatId"], caption=french)
            accessed.clear()
            stages.clear()
            movie = Path(run(False)["filename"])
            sidecar, = [p for p in movie.parent.iterdir() if p.name.startswith(movie.stem) and p.name.endswith(".fr.vtt")]
            assert "Fixture caption" in sidecar.read_text(encoding="utf-8")
            assert "/dash/spanish0.ts" in accessed and "/dash/audio0.ts" not in accessed
            assert "/dash/low0.ts" in accessed and "/dash/high0.ts" not in accessed
            assert {"video", "audio", "merging"} <= set(stages), stages
            print("Passed native setup report, chosen video and audio language, caption sidecar and merge stages")
            request = dict(action="download", id=str(uuid4()), url=base + "/signed.mp4")
            assert run(False, allow_auth=True)["type"] == "auth_required"
            request["cookies"] = [{"name": "session", "value": "fixture", "path": "/", "secure": False},
                                 {"name": "other", "value": "wrong-path", "path": "/elsewhere", "secure": False}]
            signed = run(False, fallback=True)
            assert Path(signed["filename"]).parent == root / "Downloads"
            assert Path(signed["filename"]).read_bytes() == data
            print("Passed anonymous authentication failure, signed-in retry with path-scoped cookies, and Downloads fallback")
            request = dict(action="download", id=str(uuid4()), url=base + "/test.mp4")
            assert run(True)["type"] == "paused"
            assert any((root / "AppData" / "Quarry" / "Staging" / request["id"]).iterdir())
            request["action"] = "discard"
            assert run(False)["type"] == "discarded"
            assert not (root / "AppData" / "Quarry" / "Staging" / request["id"]).exists()
            print("Passed discarding a paused helper download")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
