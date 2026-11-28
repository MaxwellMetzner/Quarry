import { formatBytes, safeName } from "./catalog.js";
import { readPlaylist, writePart } from "./hls.js";
import { jobKey, lockKey, stage, clearStage, loadPlan, storePlan, saveAssembled } from "./sessions.js";

const $ = id => document.getElementById(id);
const id = location.hash.slice(1);
const status = message => { $("status").textContent = message; };
let job, plan, variants, controller, port, busy = false;
async function persist(fields) {
  job = { ...job, ...fields };
  await chrome.storage.local.set({ [jobKey(id)]: job });
}
function controls() {
  const hls = job.kind === "hls" && !job.native;
  const complete = job.state === "complete";
  $("start").hidden = complete || busy || !hls || !plan;
  $("start").textContent = job.state === "ready" ? "Save file…" : job.next ? "Resume download" : "Download";
  $("pause").hidden = !busy || !(controller || port);
  $("pause").disabled = false;
  $("native").hidden = complete || busy || (hls && !!job.next) || job.state === "ready";
  $("native").textContent = hls ? "Use yt-dlp" : job.native ? "Resume with yt-dlp" : "Download with yt-dlp";
  $("quality-row").hidden = !variants || !!job.total;
  $("quality").disabled = busy;
  $("progress").hidden = !job.total || complete;
  if (job.total) { $("progress").max = job.total; $("progress").value = job.next || 0; }
}
function checkpointText() {
  return (job.next || 0) + " of " + job.total + " parts · " + (formatBytes(job.bytes) || "0 B");
}
async function finish(filename) {
  await persist({ state: "complete", url: "", filename });
  status("Saved " + filename);
  if (job.kind === "hls") {
    try { await clearStage(id); }
    catch { status("Saved " + filename + ". Use Forget in Downloads to clean up temporary parts."); }
  }
}
async function selectVariant() {
  const variant = variants?.[Number($("quality").value)];
  plan = null;
  if (variant?.separate) throw new Error("This quality has separate tracks. Use yt-dlp to merge them.");
  const next = await readPlaylist(variant?.url || job.url, AbortSignal.timeout(16000));
  if (next.variants) throw new Error("This stream uses nested playlists. Use yt-dlp.");
  plan = next;
  const estimate = variant?.bitrate && plan.duration ? " · ≈ " + formatBytes(variant.bitrate * plan.duration / 8) : "";
  status(plan.parts.length + " parts · " + plan.ext.toUpperCase() + estimate + ". Keep this tab open while downloading.");
}
async function initialize() {
  $("title").textContent = job.title || "Video";
  $("kind").textContent = job.kind === "hls" && !job.native ? "HLS download" : "Site extractor";
  if (job.state === "complete") { status("Saved " + job.filename); return; }
  if (job.kind !== "hls" || job.native) {
    status("yt-dlp saves the video in Downloads/VidEO. Downloads can resume when the source supports it."); return;
  }
  if (job.total) {
    plan = await loadPlan(id);
    status(job.state === "ready" ? "All parts are ready. Choose where to save the video." : "Paused · " + checkpointText());
    return;
  }
  const initial = await readPlaylist(job.url, AbortSignal.timeout(16000));
  variants = initial.variants;
  if (!variants) { plan = initial; status(plan.parts.length + " parts · " + plan.ext.toUpperCase() + ". Keep this tab open while downloading."); return; }
  for (const [index, v] of variants.entries()) {
    const label = [v.height && v.height + "p", v.bitrate && (v.bitrate / 1000000).toFixed(1) + " Mbps",
      v.separate && "Separate tracks"].filter(Boolean).join(" · ");
    $("quality").add(new Option(label || "Variant " + (index + 1), String(index)));
  }
  await selectVariant();
}

async function start() {
  if (busy) return;
  busy = true;
  try {
    if (job.state === "ready") {
      controls();
      const suggestedName = safeName(job.title) + "." + plan.ext;
      const file = await showSaveFilePicker({ suggestedName });
      status("Writing the finished video…");
      await saveAssembled(id, plan, file);
      await finish(file.name);
      return;
    }
    controller = new AbortController();
    controls();
    if (!job.total) {
      await storePlan(id, plan);
      await persist({ total: plan.parts.length, next: 0, bytes: 0 });
    }
    await persist({ state: "downloading" });
    const dir = await stage(id);
    for (let i = job.next; i < plan.parts.length; i++) {
      controller.signal.throwIfAborted();
      const file = await dir.getFileHandle(String(i), { create: true });
      const bytes = await writePart(plan.parts[i], plan.ext, i, await file.createWritable(), controller.signal);
      await persist({ next: i + 1, bytes: job.bytes + bytes });
      $("progress").hidden = false; $("progress").max = job.total; $("progress").value = job.next;
      status(checkpointText());
    }
    await persist({ state: "ready" });
    status("All parts are ready. Choose where to save the video.");
  } catch (error) {
    if (job.state === "ready") status(error.name === "AbortError" ? "The finished video is ready to save." : error.message);
    else {
      await persist({ state: "paused" });
      status(error.name === "AbortError" ? "Paused · " + checkpointText() : error.message + " Completed parts are retained.");
    }
  } finally { busy = false; controller = null; controls(); }
}

async function nativeDownload() {
  if (busy) return;
  busy = true;
  $("setup").hidden = true;
  status("Connecting to the local site extractor…");
  try {
    await persist({ native: true, state: "downloading" });
    port = chrome.runtime.connectNative("org.video.downloader");
    controls();
    const result = await new Promise((resolve, reject) => {
      port.onMessage.addListener(m => {
        if (m.type === "progress") status(m.message);
        else if (m.type === "done") resolve(m.filename);
        else if (m.type === "paused") resolve(null);
        else reject(new Error(m.message || "The extractor could not finish."));
      });
      port.onDisconnect.addListener(() => reject(new Error(chrome.runtime.lastError?.message || "The extractor disconnected.")));
      port.postMessage({ action: "download", id, url: job.url });
    });
    if (result) await finish(result);
    else { await persist({ state: "paused" }); status("Paused. The helper retained partial files."); }
  } catch (error) {
    const missing = /native messaging host|native host|not found|access to the specified native/i.test(error.message);
    await persist({ state: "paused", native: missing && !job.next && job.kind === "hls" ? false : true });
    $("setup").hidden = !missing;
    status(error.message);
  } finally { port?.disconnect(); port = null; busy = false; controls(); }
}

$("install").textContent = "python native/install.py " + chrome.runtime.id;
$("pause").onclick = () => {
  $("pause").disabled = true;
  if (port) { port.postMessage({ action: "pause" }); status("Pausing at the next download checkpoint…"); }
  else controller?.abort();
};
$("quality").onchange = async () => {
  busy = true; controls();
  try { await selectVariant(); } catch (error) { status(error.message); }
  finally { busy = false; controls(); }
};
$("start").onclick = start;
$("native").onclick = nativeDownload;
navigator.locks.request(lockKey(id), { ifAvailable: true }, async lock => {
  job = (await chrome.storage.local.get(jobKey(id)))[jobKey(id)];
  if (!job || !lock) {
    $("title").textContent = job ? "Transfer already open" : "Transfer unavailable";
    status(job ? "Return to its open tab to control the download." : "Open Downloads or scan the video again.");
    return;
  }
  try { await initialize(); } catch (error) { status(error.message); }
  controls();
  // Closing this page releases the lock, even when Chrome exits mid-transfer.
  await new Promise(() => {});
});
