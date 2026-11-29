"""Register the FrameHarbor native host for this user and this unpacked extension ID."""

import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extension_id", help="32-letter ID shown at chrome://extensions")
    args = parser.parse_args()
    if not re.fullmatch("[a-p]{32}", args.extension_id):
        parser.error("Expected the 32-letter Chrome extension ID.")
    if importlib.util.find_spec("yt_dlp") is None:
        parser.error("Install yt-dlp into this Python environment first.")

    name = "org.video.downloader"
    if os.name == "nt":
        directory = Path(os.environ["LOCALAPPDATA"]) / "VidEO" / "NativeHost"
        manifests = directory
    elif sys.platform == "darwin":
        directory = Path.home() / "Library/Application Support/VidEO"
        manifests = Path.home() / "Library/Application Support/Google/Chrome/NativeMessagingHosts"
    else:
        config = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
        directory = config / "VidEO"
        manifests = config / "google-chrome/NativeMessagingHosts"
    directory.mkdir(parents=True, exist_ok=True)
    manifests.mkdir(parents=True, exist_ok=True)
    host = directory / "host.py"
    shutil.copyfile(Path(__file__).with_name("host.py"), host)
    python = os.path.abspath(sys.executable)
    if os.name == "nt":
        launcher = directory / "launch.cmd"
        launcher.write_text('@echo off\nsetlocal DisableDelayedExpansion\n"' + python.replace("%", "%%") +
                            '" -u "%~dp0host.py"\n', encoding="mbcs")
    else:
        launcher = directory / "launch"
        launcher.write_text("#!/bin/sh\nexec " + shlex.quote(python) + " -u " + shlex.quote(str(host)) + "\n", encoding="utf-8")
        launcher.chmod(0o700)
    manifest = manifests / (name + ".json")
    manifest.write_text(json.dumps({
        "name": name, "description": "FrameHarbor local yt-dlp downloader",
        "path": str(launcher), "type": "stdio",
        "allowed_origins": ["chrome-extension://" + args.extension_id + "/"],
    }, indent=2), encoding="utf-8")
    if os.name == "nt":
        import winreg
        key = r"Software\Google\Chrome\NativeMessagingHosts" + "\\" + name
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as handle:
            winreg.SetValueEx(handle, "", 0, winreg.REG_SZ, str(manifest))
    print("Registered FrameHarbor for Chrome extension", args.extension_id)
    print("Native host manifest:", manifest)


if __name__ == "__main__":
    main()
