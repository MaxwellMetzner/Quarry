import { helperSetupError } from "./helper-results.js";

const $ = id => document.getElementById(id);
const { os } = await chrome.runtime.getPlatformInfo();
const python = os === "win" ? "py -3" : "python3";
$("python-version").textContent = python + " --version";
$("pip-install").textContent = python + ' -m pip install -U "yt-dlp[default,curl-cffi]"';
$("install").textContent = python + " native/install.py " + chrome.runtime.id;
if (os === "win") {
  $("powershell-setup").textContent = [
    "& {",
    "  $ErrorActionPreference = 'Stop'",
    "  function IsQuarryFolder($folder) {",
    "    (Test-Path -LiteralPath (Join-Path $folder 'native\\install.py') -PathType Leaf) -and",
    "      (Test-Path -LiteralPath (Join-Path $folder 'extension\\manifest.json') -PathType Leaf)",
    "  }",
    "  $quarry = (Get-Location).Path",
    "  if (!(IsQuarryFolder $quarry)) {",
    '    $quarry = (Read-Host "Paste the path to the Quarry folder").Trim().Trim(\'"\')',
    "    if (!$quarry -or !(IsQuarryFolder $quarry)) { throw 'Choose the Quarry folder containing native and extension.' }",
    "  }",
    "  function InstallPackage($id) {",
    "    if (!(Get-Command winget -ErrorAction SilentlyContinue)) { throw 'WinGet is unavailable. Install App Installer or follow manual setup in Quarry.' }",
    "    winget install -e --id $id --accept-package-agreements --accept-source-agreements",
    "    if ($LASTEXITCODE -ne 0) { throw \"WinGet could not install $id ($LASTEXITCODE). See the output above.\" }",
    "  }",
    "  $python = Get-Command py -ErrorAction SilentlyContinue",
    "  if ($python) { py -3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' }",
    "  if (!$python -or $LASTEXITCODE -ne 0) { InstallPackage Python.Python.3.13 }",
    "  if (!(Get-Command ffmpeg -ErrorAction SilentlyContinue) -or !(Get-Command ffprobe -ErrorAction SilentlyContinue)) { InstallPackage Gyan.FFmpeg }",
    "  if (!(Get-Command deno -ErrorAction SilentlyContinue)) { InstallPackage DenoLand.Deno }",
    '  $env:Path += ";" + [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")',
    "  foreach ($tool in 'py', 'ffmpeg', 'ffprobe', 'deno') {",
    "    if (!(Get-Command $tool -ErrorAction SilentlyContinue)) { throw \"Cannot find $tool. Open a new PowerShell window and rerun setup.\" }",
    "  }",
    '  py -3 -m pip install -U "yt-dlp[default,curl-cffi]"',
    "  if ($LASTEXITCODE -ne 0) { throw 'Could not install yt-dlp. See the output above.' }",
    "  py -3 (Join-Path $quarry 'native\\install.py') " + chrome.runtime.id,
    "  if ($LASTEXITCODE -ne 0) { throw 'Could not register the Quarry helper. See the output above.' }",
    "  Write-Host 'Setup complete. Fully quit and reopen Chrome, then test the helper in Quarry Settings.'",
    "}",
  ].join("\n");
  $("copy-setup").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("powershell-setup").textContent);
      $("copy-report").textContent = "Copied. Paste into PowerShell.";
    } catch (error) {
      $("windows-setup").querySelector("details").open = true;
      $("copy-report").textContent = "Could not copy automatically. Copy the command below. " + error.message;
    }
  };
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
    const lines = ["Helper connected", result.ytDlp ? "yt-dlp " + result.ytDlp : "Install yt-dlp using the setup above."];
    lines.push(result.ffmpeg ? "FFmpeg available" : "Install FFmpeg and check PATH.");
    lines.push(result.ffprobe ? "ffprobe available" : "Install ffprobe and check PATH.");
    report.textContent = lines.join(" · ");
  } catch (error) {
    report.textContent = helperSetupError(error.message) ? "Could not connect to the helper. Follow the quick setup, or the manual setup below. " + error.message : error.message;
  } finally { $("check-helper").disabled = false; }
};
