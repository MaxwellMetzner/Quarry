"""Exercise the native messaging protocol, including a real yt-dlp Range resume."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from uuid import uuid4


def main():
    host = Path(__file__).resolve().parents[1] / "native" / "host.py"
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
        binary_dir = root / "bin"
        binary_dir.mkdir()
        shutil.copy2(ffmpeg, binary_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg"))
        ranges = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path.startswith("/dash/"):
                    file = media_dir / Path(self.path).name
                    if not file.exists():
                        self.send_error(404)
                        return
                    body = file.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/dash+xml" if file.suffix == ".mpd" else "application/octet-stream")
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

        def run(pause):
            env = dict(os.environ, USERPROFILE=temp, HOME=temp, NO_PROXY="127.0.0.1,localhost",
                       PATH=str(binary_dir) + os.pathsep + os.environ["PATH"])
            proc = subprocess.Popen([sys.executable, "-u", str(host)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)

            def send(fields):
                message = json.dumps(fields).encode()
                proc.stdin.write(struct.pack("=I", len(message)) + message)
                proc.stdin.flush()

            try:
                send(request)
                while True:
                    header = proc.stdout.read(4)
                    assert len(header) == 4, "Host exited without a terminal message"
                    length, = struct.unpack("=I", header)
                    message = json.loads(proc.stdout.read(length))
                    assert message["type"] != "error", message
                    if message["type"] in ("paused", "done", "video"):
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
            assert run(True)["type"] == "paused"
            done = run(False)
            assert done["type"] == "done"
            assert Path(done["filename"]).read_bytes() == data
            assert any(start > 0 for start in ranges), "Expected yt-dlp to resume from a saved byte offset"
            print("Passed native protocol, yt-dlp pause, HTTP Range resume, and output byte comparison")
            request.update(id=str(uuid4()), url=f"http://127.0.0.1:{server.server_port}/dash/manifest.mpd")
            request["action"] = "inspect"
            count = len(list((root / "Downloads" / "VidEO").iterdir()))
            preview = run(False)
            assert preview["type"] == "video" and preview["height"] == 180 and preview["duration"] > 0
            assert preview["formatId"] and preview["videoId"]
            assert count == len(list((root / "Downloads" / "VidEO").iterdir()))
            request.update(action="download", formatId=preview["formatId"], videoId=preview["videoId"])
            result = run(False)
            subprocess.run([ffmpeg, "-loglevel", "error", "-i", result["filename"], "-map", "0:v:0", "-map", "0:a:0",
                            "-f", "null", "-"], check=True)
            print("Passed DASH extraction and FFmpeg merge with decodable video and audio")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
