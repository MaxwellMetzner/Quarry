import { helperSetupError } from "./helper-results.js";

const $ = id => document.getElementById(id);
const { os } = await chrome.runtime.getPlatformInfo();
const python = os === "win" ? "py -3" : "python3";
$("python-version").textContent = python + " --version";
$("pip-install").textContent = python + " -m pip install -U yt-dlp";
$("install").textContent = python + " native/install.py " + chrome.runtime.id;
$("check-helper").onclick = async () => {
  $("check-helper").disabled = true;
  const report = $("helper-report");
  report.textContent = "Contacting the local helper…";
  try {
    const result = await chrome.runtime.sendNativeMessage("org.video.downloader", { action: "setup" });
    if (result?.type !== "setup") {
      report.textContent = "The registered helper uses an older protocol. Rerun the registration command in step 3.";
      return;
    }
    const lines = ["Helper connected", result.ytDlp ? "yt-dlp " + result.ytDlp : "Install yt-dlp using step 3."];
    lines.push(result.ffmpeg ? "FFmpeg available" : "Install FFmpeg and check PATH (step 2).");
    lines.push(result.ffprobe ? "ffprobe available" : "Install ffprobe and check PATH (step 2).");
    report.textContent = lines.join(" · ");
  } catch (error) {
    report.textContent = helperSetupError(error.message) ? "Could not connect to the helper. Follow steps 1–4. " + error.message : error.message;
  } finally { $("check-helper").disabled = false; }
};
