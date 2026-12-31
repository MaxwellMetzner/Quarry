import { formatBytes, safeName, sourceLink } from "./catalog.js";
import { cookieSite, siteCookies } from "./site-cookies.js";
import { helperSetupError, nativeProgress } from "./helper-results.js";
import { scanTab } from "./scan.js";
import { mediaIdentity, readPlaylist, writePart } from "./hls.js";
import { downloadBlob, downloadUrl, notifyDownloadComplete } from "./downloads.js";
import { jobKey, lockKey, stage, clearStage, loadPlan, storePlan, refreshPlan, saveAssembled } from "./sessions.js";
import { useSourceHeaders } from "./source-headers.js";

const $ = id => document.getElementById(id);
const id = location.hash.slice(1);
const status = message => { $("status").textContent = message; };
let job, plan, variants, controller, port, busy = false, finding = false, discarded = false, delivering = false, delivered = null;
async function persist(fields) {
  job = { ...job, ...fields };
  await chrome.storage.local.set({ [jobKey(id)]: job });
}
function controls() {
  const hls = job.kind === "hls" && !job.native;
  const complete = job.state === "complete" || discarded;
  if (busy || complete) $("cookie-retry").hidden = true;
  $("kind").textContent = hls ? "HLS download" : "yt-dlp download";
  $("start").hidden = complete || busy || !hls || !plan;
  $("start").textContent = job.state === "ready" ? "Send to Downloads" : job.next ? "Resume download" : "Download";
  $("pause").hidden = !busy || !(controller || port) || delivering;
  $("pause").disabled = false;
  $("pause").textContent = finding ? "Cancel search" : "Pause";
  const nativePartial = job.native && (job.trackBytes > 0 || job.staged);
  $("discard").hidden = busy || complete || !(hls ? job.total : nativePartial);
  $("show-file").hidden = !job.chromeId;
  $("native").hidden = complete || busy || (hls && !!job.next) || job.state === "ready";
  $("native").textContent = hls ? "Use yt-dlp" : job.staged ? "Send to Downloads" : job.native ? "Resume with yt-dlp" : "Download with yt-dlp";
  $("quality-row").hidden = !variants || !!job.total;
  $("quality").disabled = busy;
  $("native").disabled = !!variants && $("quality").selectedIndex < 0;
  $("refresh").hidden = !hls || busy || !job.total || job.next >= job.total || complete;
  $("recover").hidden = $("refresh").hidden || !job.page?.url || !plan;
  const total = hls ? job.total : job.trackTotal;
  $("progress").hidden = !total || complete;
  if (total) { $("progress").max = total; $("progress").value = (hls ? job.next : job.trackBytes) || 0; }
}
function checkpointText() {
  return (job.next || 0) + " of " + job.total + " parts · " + (formatBytes(job.bytes) || "0 B");
}
async function finish(filename, chromeId) {
  await persist({ state: "complete", url: "", variantUrl: null, audioUrls: null, progress: null, staged: false, filename, ...(chromeId && { chromeId }) });
  sessionStorage.removeItem(jobKey(id));
  try { await notifyDownloadComplete(filename, id); }
  catch (error) { console.warn("Could not display download notification:", error); }
  status("Saved to Downloads · " + filename.split(/[/\\]/).pop());
  if (job.kind === "hls") {
    try { await clearStage(id); }
    catch { status("Saved " + filename + ". Use Remove from list in Downloads to clean up temporary parts."); }
  }
}
async function selectVariant() {
  const variant = variants?.[Number($("quality").value)];
  plan = null;
  job.variantUrl = variant?.url || null;
  job.audioUrls = variant?.audioUrls || [];
  job.variantBitrate = variant?.bitrate;
  if (variant?.separate) throw new Error("This quality has separate tracks. Use yt-dlp to merge them.");
  const next = await readPlaylist(variant?.url || job.url, AbortSignal.timeout(16000));
  if (next.variants) throw new Error("This stream uses nested playlists. Use yt-dlp.");
  plan = next;
  const estimate = variant?.bitrate && plan.duration ? " · ≈ " + formatBytes(variant.bitrate * plan.duration / 8) : "";
  status(plan.parts.length + " parts · " + plan.ext.toUpperCase() + estimate + ". Keep this tab open while downloading.");
}
async function initialize() {
  $("title").textContent = job.title || "Video";
  const origin = sourceLink(job);
  if (origin) $("title").after(origin);
  if (job.state === "complete") { status("Saved " + job.filename); return; }
  if (job.kind !== "hls" || job.native) {
    if (job.state === "downloading") await persist({ state: "paused" });
    status(job.staged ? "The video is finished. Send it to Downloads to save it with Chrome." :
      "yt-dlp prepares the video, then Chrome saves it to Downloads. Downloads can resume when the source supports it."); return;
  }
  if (job.total) {
    plan = await loadPlan(id);
    if (job.state === "downloading") await persist({ state: "paused" });
    status(job.state === "ready" ? "All parts are ready to send to Downloads." : "Paused · " + checkpointText());
    return;
  }
  const initial = await readPlaylist(job.url, AbortSignal.timeout(16000));
  variants = initial.variants;
  if (!variants && job.variantUrl) throw new Error("The selected quality has disappeared. Scan the page again.");
  if (!variants) { plan = initial; status(plan.parts.length + " parts · " + plan.ext.toUpperCase() + ". Keep this tab open while downloading."); return; }
  for (const [index, v] of variants.entries()) {
    const label = [v.height && v.height + "p", v.bitrate && (v.bitrate / 1000000).toFixed(1) + " Mbps",
      v.separate && "Separate tracks"].filter(Boolean).join(" · ");
    $("quality").add(new Option(label || "Variant " + (index + 1), String(index)));
  }
  if (job.variantUrl) {
    let matches = variants.filter(v => v.url === job.variantUrl);
    if (!matches.length) matches = variants.filter(v => mediaIdentity(v.url) === mediaIdentity(job.variantUrl));
    if (matches.length > 1) {
      const tracks = urls => JSON.stringify((urls || []).map(mediaIdentity).sort());
      matches = matches.filter(v => v.bitrate === job.variantBitrate && tracks(v.audioUrls) === tracks(job.audioUrls));
    }
    const index = matches.length === 1 ? variants.indexOf(matches[0]) : -1;
    $("quality").selectedIndex = index;
    if (index < 0) throw new Error("The selected quality changed. Choose an available quality to continue.");
  }
  await selectVariant();
}

async function start() {
  if (busy) return;
  busy = true;
  try {
    if (job.state === "ready") {
      controls();
      await sendToDownloads();
      return;
    }
    controller = new AbortController();
    controls();
    if (!job.total) {
      await storePlan(id, plan);
      await persist({ total: plan.parts.length, next: 0, bytes: 0 });
    }
    const started = performance.now(), initialBytes = job.bytes;
    await persist({ state: "downloading", speed: 0 });
    controls();
    const dir = await stage(id);
    for (let i = job.next; i < plan.parts.length; i++) {
      controller.signal.throwIfAborted();
      const file = await dir.getFileHandle(String(i), { create: true });
      const bytes = await writePart(plan.parts[i], plan.ext, i, await file.createWritable(), controller.signal);
      const speed = (job.bytes + bytes - initialBytes) * 1000 / Math.max(1, performance.now() - started);
      await persist({ next: i + 1, bytes: job.bytes + bytes, speed });
      $("progress").hidden = false; $("progress").max = job.total; $("progress").value = job.next;
      status(checkpointText() + " · " + formatBytes(speed) + "/s");
    }
    await persist({ state: "ready" });
    await sendToDownloads();
  } catch (error) {
    if (job.state === "ready") status(error.name === "AbortError" ? "The finished video is ready to send to Downloads." : error.message);
    else {
      await persist({ state: "paused" });
      const blocked = /Segment request returned HTTP 4\d\d/.test(error.message) && !job.next;
      status(error.name === "AbortError" ? "Paused · " + checkpointText() : error.message +
        (blocked ? " The site refused the first part. Select Use yt-dlp to download it with the site extractor." : " Completed parts are retained."));
    }
  } finally { busy = false; controller = null; controls(); }
}

async function sendToDownloads() {
  const filename = safeName(job.title) + "." + plan.ext;
  controller = null;
  controls();
  $("progress").hidden = false;
  $("progress").removeAttribute("value");
  status("Assembling the finished video…");
  const dir = await stage(id);
  const output = await dir.getFileHandle("assembled." + plan.ext, { create: true });
  await saveAssembled(id, plan, output);
  status("Sending " + filename + " to Downloads…");
  const file = await output.getFile();
  const saved = await downloadBlob(file.slice(0, file.size, plan.ext === "ts" ? "video/mp2t" : "video/mp4"), filename, current => {
    $("progress").max = file.size || 1;
    $("progress").value = current.bytesReceived;
  });
  await finish(saved.filename, saved.id);
}

async function nativeDownload(authenticated = false) {
  if (busy || (variants && $("quality").selectedIndex < 0)) return;
  busy = true;
  $("setup").hidden = true;
  $("cookie-retry").hidden = true;
  status("Connecting to the local site extractor…");
  let writes = Promise.resolve();
  try {
    const cookies = authenticated ? await siteCookies(job.page?.url, job.url) : null;
    port = chrome.runtime.connectNative("org.video.downloader");
    controls();
    $("progress").hidden = false;
    $("progress").removeAttribute("value");
    const result = await new Promise((resolve, reject) => {
      port.onMessage.addListener(m => {
        if (m.type === "progress") {
          status(nativeProgress(m));
          const progress = { stage: m.stage || "", bytes: m.bytes || 0, total: m.total || 0,
            speed: m.speed || 0, eta: m.eta ?? null };
          $("progress").hidden = false;
          if (progress.total > 0) { $("progress").max = progress.total; $("progress").value = progress.bytes; }
          else $("progress").removeAttribute("value");
          writes = writes.then(() => persist({ native: true, state: "downloading", progress,
            trackBytes: progress.bytes, trackTotal: progress.total }));
        }
        else if (m.type === "ready") {
          delivering = true;
          controls();
          writes = writes.then(() => persist({ native: true, staged: true, state: "downloading", progress: { stage: "delivering" } }));
          deliverStaged(m.files).then(item => { delivered = item; port.postMessage({ action: "delivered" }); }, error => {
            if (error.code === "USER_CANCELED") { resolve({ canceled: true }); return; }
            status("Chrome could not save the file. Moving it to your Downloads folder instead…");
            port.postMessage({ action: "fallback" });
          });
        }
        else if (m.type === "done") resolve(m.delivered ? { item: delivered } : { filename: m.filename });
        else if (m.type === "paused") resolve(null);
        else if (m.type === "auth_required") {
          const host = cookieSite(job.page?.url, job.url);
          if (host && !authenticated) {
            $("cookie-retry").textContent = "Retry with cookies from " + host;
            $("cookie-retry").hidden = false;
          }
          reject(new Error(host ? m.message : "Sign-in required. Open the source page and use Find with yt-dlp there."));
        }
        else reject(new Error(m.message || "The extractor could not finish."));
      });
      port.onDisconnect.addListener(() => reject(new Error(chrome.runtime.lastError?.message || "The extractor disconnected.")));
      port.postMessage({ ...(cookies && { cookies }), action: job.variantUrl ? "downloadVariant" : "download",
        variantUrl: job.variantUrl, audioUrls: job.audioUrls, id, url: job.url,
        formatId: job.formatId, videoId: job.videoId, caption: job.caption });
    });
    await writes;
    if (result?.item) await finish(result.item.filename, result.item.id);
    else if (result?.filename) await finish(result.filename);
    else if (result?.canceled) {
      await persist({ native: true, state: "paused", progress: null });
      status("Chrome download canceled. The finished video is still held by the helper. Send it to Downloads again or discard it.");
    } else {
      await persist({ native: true, state: "paused" });
      status("Paused. The helper retained partial files.");
    }
  } catch (error) {
    await writes;
    if (job.state !== "new") await persist({ state: "paused" });
    $("setup").hidden = !helperSetupError(error.message);
    status(job.variantUrl && /unrecognized/i.test(error.message) ? "Update the local Quarry helper to download this quality." : error.message);
  } finally { port?.disconnect(); port = null; busy = delivering = false; delivered = null; controls(); }
}

async function deliverStaged(files) {
  let first;
  for (const [index, file] of files.entries()) {
    status("Saving " + file.name + " to Chrome Downloads…");
    $("progress").hidden = false;
    $("progress").max = file.size || 1;
    $("progress").value = 0;
    const item = await downloadUrl(file.url, file.name, current => {
      $("progress").value = current.bytesReceived;
      status("Saving to Chrome Downloads · " + formatBytes(current.bytesReceived) + " of " + formatBytes(file.size));
    });
    if (index === 0) first = item;
  }
  return first;
}

async function discardNative() {
  const reply = await chrome.runtime.sendNativeMessage("org.video.downloader", { action: "discard", id });
  if (reply?.type !== "discarded") throw new Error(reply?.message || "Update the local Quarry helper to discard partial files.");
}

async function recover() {
  if (busy || !plan || $("recover").hidden) return;
  busy = finding = true;
  controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
  controls();
  let verified = false;
  try {
    const transferTab = await chrome.tabs.getCurrent();
    const source = await chrome.tabs.create({ url: job.page.url, active: true });
    status("Looking for a fresh playlist on the source page. Press Play there if the video loads on demand.");
    const attempted = new Map();
    const preferred = [job.url, plan.mediaUrl].filter(Boolean).map(mediaIdentity);
    while (!verified) {
      signal.throwIfAborted();
      const current = await chrome.tabs.get(source.id);
      if (/^https?:/.test(current.url || "")) {
        const result = await scanTab(source.id, { probeBlobs: false }).catch(() => ({ items: [] }));
        const urls = [...new Set(result.items.filter(i => i.kind === "hls").map(i => i.url))];
        urls.sort((a, b) => Number(preferred.includes(mediaIdentity(b))) - Number(preferred.includes(mediaIdentity(a))));
        for (const url of urls) {
          if (Date.now() - (attempted.get(url) || 0) < 10000) continue;
          attempted.set(url, Date.now());
          try { plan = await refreshPlan(id, plan, job.next, url, signal, { checkNext: true }); }
          catch { signal.throwIfAborted(); continue; }
          await persist({ url, state: "paused" });
          verified = true;
          break;
        }
      }
      if (!verified) await new Promise(resolve => setTimeout(resolve, 1000));
    }
    await chrome.tabs.update(transferTab.id, { active: true });
  } catch (error) {
    status(signal.aborted ? (controller.signal.aborted ? "Search canceled." : "No matching playable playlist found in one minute.") +
      " Saved parts are intact. You can paste a fresh playlist link below." : error.message);
  } finally { busy = finding = false; controller = null; controls(); }
  if (verified) await start();
}
$("recover").onclick = recover;

$("refresh-form").onsubmit = async event => {
  event.preventDefault();
  if (busy || !plan) return;
  const link = $("playlist-url").value.trim();
  busy = true;
  controls();
  status("Checking the playlist and saved media checkpoint…");
  try {
    plan = await refreshPlan(id, plan, job.next, link, AbortSignal.timeout(45000));
    await persist({ url: link, state: "paused" });
    $("playlist-url").value = "";
    $("refresh").open = false;
    status("Link updated. Resume from " + checkpointText() + ".");
  } catch (error) { status(error.message); }
  finally { busy = false; controls(); }
};
$("pause").onclick = () => {
  $("pause").disabled = true;
  if (port) { port.postMessage({ action: "pause" }); status("Pausing at the next download checkpoint…"); }
  else controller?.abort();
};
$("discard").onclick = async () => {
  const native = job.kind !== "hls" || job.native;
  if (busy || !confirm(native ? "Discard the partial yt-dlp download? You will need to start this video again." :
    "Discard the downloaded parts? You will need to start this video again.")) return;
  busy = true;
  controls();
  try {
    if (native) await discardNative();
    else await clearStage(id);
    await chrome.storage.local.remove(jobKey(id));
    sessionStorage.removeItem(jobKey(id));
    discarded = true;
    status("Download discarded. Scan the source page to start again.");
  } catch (error) { status(error.message); }
  finally { busy = false; controls(); }
};
$("show-file").onclick = async () => {
  try {
    const [download] = await chrome.downloads.search({ id: job.chromeId });
    if (!download?.exists) throw new Error("Chrome can no longer find this download. Check your Downloads folder.");
    chrome.downloads.show(job.chromeId);
  } catch (error) { status(error.message); }
};
$("quality").onchange = async () => {
  busy = true; controls();
  try { await selectVariant(); } catch (error) { status(error.message); }
  finally { busy = false; controls(); }
};
$("start").onclick = start;
$("native").onclick = () => nativeDownload();
$("cookie-retry").onclick = () => nativeDownload(true);
navigator.locks.request(lockKey(id), { ifAvailable: true }, async lock => {
  const key = jobKey(id);
  const draft = (await chrome.storage.session.get(key))[key];
  job = (await chrome.storage.local.get(key))[key] || draft || JSON.parse(sessionStorage.getItem(key));
  if (!job || !lock) {
    $("title").textContent = job ? "Transfer already open" : "Transfer unavailable";
    status(job ? "Return to its open tab to control the download." : "Open Downloads or scan the video again.");
    return;
  }
  const autoStart = job.autoStart && job.state === "new";
  if (draft) {
    job.autoStart = false;
    sessionStorage.setItem(key, JSON.stringify(job));
    await chrome.storage.session.remove(key);
  }
  try { await useSourceHeaders(job.page?.url); }
  catch (error) { console.warn("Could not apply source page headers:", error); }
  try { await initialize(); } catch (error) { status(error.message); }
  controls();
  const intent = "recover:" + id;
  async function consumeIntent() {
    const stamp = (await chrome.storage.session.get(intent))[intent];
    if (!stamp) return;
    await chrome.storage.session.remove(intent);
    if (Date.now() - stamp < 30000) await recover();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[intent]?.newValue) consumeIntent().catch(error => status(error.message));
  });
  await consumeIntent();
  if (autoStart) {
    if (job.kind !== "hls" || variants?.[$("quality").selectedIndex]?.separate) await nativeDownload();
    else if (plan) await start();
  }
  // Closing this page releases the lock, even when Chrome exits mid-transfer.
  await new Promise(() => {});
});
