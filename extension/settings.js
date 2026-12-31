import { helperSetupError } from "./helper-results.js";

const $ = id => document.getElementById(id);
const { os } = await chrome.runtime.getPlatformInfo();
const python = os === "win" ? "py -3" : "python3";
$("python-version").textContent = python + " --version";
$("pip-install").textContent = python + ' -m pip install -U "yt-dlp[default,curl-cffi]"';
$("install").textContent = python + " native/install.py " + chrome.runtime.id;
if (os === "win") {
  const winget = "--accept-package-agreements --accept-source-agreements";
  $("powershell-location").textContent = [
    '$quarry = (Read-Host "Paste the path to the extracted Quarry folder").Trim(\'"\')',
    "Set-Location $quarry",
    'if (!(Test-Path ".\\native\\install.py") -or !(Test-Path ".\\extension\\manifest.json")) { throw "That folder does not contain Quarry. Choose the extracted folder containing native and extension." }',
  ].join("\n");
  $("powershell-setup").textContent = [
    "winget install -e --id Python.Python.3.13 " + winget,
    "winget install -e --id Gyan.FFmpeg " + winget,
    "winget install -e --id DenoLand.Deno " + winget,
    '$env:Path = [Environment]::GetEnvironmentVariable("Path", "User") + ";" + [Environment]::GetEnvironmentVariable("Path", "Machine")',
    'py -3 -m pip install -U "yt-dlp[default,curl-cffi]"',
    "py -3 native\\install.py " + chrome.runtime.id,
  ].join("\n");
  $("windows-setup").hidden = false;
} else $("manual-setup").open = true;
$("check-helper").onclick = async () => {
  $("check-helper").disabled = true;
  const report = $("helper-report");
  report.textContent = "Contacting the local helper…";
  try {
    const result = await chrome.runtime.sendNativeMessage("org.video.downloader", { action: "setup" });
    if (result?.type !== "setup") {
      report.textContent = "The registered helper uses an older protocol. Rerun the registration command in the setup above.";
      return;
    }
    const lines = ["Helper connected", result.ytDlp ? "yt-dlp " + result.ytDlp : "Install yt-dlp using step 3."];
    lines.push(result.ffmpeg ? "FFmpeg available" : "Install FFmpeg and check PATH (step 2).");
    lines.push(result.ffprobe ? "ffprobe available" : "Install ffprobe and check PATH (step 2).");
    report.textContent = lines.join(" · ");
  } catch (error) {
    report.textContent = helperSetupError(error.message) ? "Could not connect to the helper. Follow the quick setup, or the manual setup below. " + error.message : error.message;
  } finally { $("check-helper").disabled = false; }
};
