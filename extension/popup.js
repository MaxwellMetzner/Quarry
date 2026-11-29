import { associateStreams, fileExtension, formatBytes, formatDuration, rankedCandidates, safeName, sourcePage } from "./catalog.js";
import { scanFrame, saveBlob } from "./discovery.js";
import { enrichCandidates } from "./metadata.js";
import { requestPlayback } from "./playback.js";

const $ = id => document.getElementById(id);
let tab, scanning, inspected, browserItems = [];
const labels = { hls: "HLS", dash: "DASH", blob: "Blob", stream: "Player", file: "Video file", native: "yt-dlp" };

function displayName(item) {
  if (item.title) return item.title;
  let path = new URL(item.url).pathname.split("/").pop();
  try { path = decodeURIComponent(path); } catch { /* Keep the encoded name. */ }
  return path && path.length <= 80 ? path : tab.title || "Video";
}
function notify(message) {
  $("notice").textContent = message;
  $("notice").hidden = false;
}
async function openTransfer(kind, url, title, selection = {}) {
  const id = crypto.randomUUID();
  const key = "job:" + id;
  await chrome.storage.session.set({ [key]: { id, kind, url, title, page: sourcePage(tab.url, tab.title),
    created: Date.now(), state: "new", ...selection } });
  try { await chrome.tabs.create({ url: chrome.runtime.getURL("transfer.html") + "#" + id }); }
  catch (error) { await chrome.storage.session.remove(key); throw error; }
}
function startInspected() {
  return openTransfer("site", tab.url, inspected.title, {
    formatId: inspected.formatId, videoId: inspected.videoId, autoStart: true,
  });
}
async function download(item) {
  const title = displayName(item);
  if (item.kind === "native") { await startInspected(); return; }
  if (["hls", "dash", "stream"].includes(item.kind)) {
    const page = /^https?:\/\//.test(item.frameUrl) ? item.frameUrl : tab.url;
    await openTransfer(item.kind, item.kind === "stream" ? page : item.url, title, { autoStart: item.kind !== "hls" });
    return;
  }
  const ext = fileExtension(item);
  const name = safeName(title);
  const filename = ext && !name.toLowerCase().endsWith("." + ext) ? name + "." + ext : name;
  if (item.kind === "blob") {
    await chrome.storage.session.set({ ["blob:" + item.url]: { time: Date.now(), title, page: sourcePage(tab.url, tab.title) } });
    await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [item.documentId] },
      func: saveBlob, args: [item.url, filename] });
    notify("Download requested from the player.");
  } else {
    const reply = await chrome.runtime.sendMessage({ action: "direct", url: item.url, filename: ext ? filename : "", title,
      page: sourcePage(tab.url, tab.title) });
    if (!reply?.ok) throw new Error(reply?.message || "Chrome could not start the download.");
    notify("Download started. Open Downloads below for progress and pause controls.");
  }
}

function render() {
  let items = browserItems.map(item => ({ ...item }));
  const matching = inspected?.directUrl && items.find(i => i.kind === "file" && i.url === inspected.directUrl);
  if (matching) {
    matching.duration ||= inspected.duration;
    matching.height ||= inspected.height;
    if (!matching.size) { matching.size = inspected.size; matching.estimated = inspected.estimated; }
    matching.hasNative = true;
  } else if (inspected) {
    items.push({ ...inspected, url: tab.url, kind: "native", source: "yt-dlp" });
  }
  items = rankedCandidates(items);
  const best = items.find(i => i.kind !== "stream" && !i.problem);
  const expanded = new Set([...$("results").querySelectorAll("details[open]")].map(el => el.parentElement.dataset.source));
  $("results").replaceChildren();
  $("status").textContent = items.length ? items.length + (items.length === 1 ? " source found" : " sources found") :
    "No video found yet. Try Play & scan to load the player.";
  for (const item of items) {
    const card = document.createElement("article");
    card.dataset.source = item.kind + " " + item.url;
    const text = (tag, cls, value, parent = card) => {
      const el = document.createElement(tag); el.className = cls; el.textContent = value; parent.append(el); return el;
    };
    const heading = text("div", "source-heading", "");
    const name = text("h2", "", displayName(item), heading);
    name.title = name.textContent;
    if (item === best) { card.className = "best"; text("span", "pick", "Recommended", heading); }
    const format = item.kind === "file" && fileExtension(item) ? fileExtension(item).toUpperCase() : labels[item.kind];
    const meta = [format, item.height && item.height + "p", formatDuration(item.duration),
      item.size ? (item.estimated ? "≈ " : "") + formatBytes(item.size) : ""].filter(Boolean).join(" · ");
    const host = new URL(item.url.startsWith("blob:") ? item.url.slice(5) : item.url, tab.url).hostname;
    const button = text("button", item === best ? "" : "quiet",
      item.kind === "stream" || item.kind === "dash" ? "Use yt-dlp" : item.kind === "hls" ? "Open stream" : "Download");
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await download(item); } catch (error) { notify(error.message); }
      finally { button.disabled = false; }
    });
    const details = text("details", "source-details", "");
    details.open = expanded.has(card.dataset.source);
    text("summary", "", meta, details);
    text("p", "source", (item.likelyPlayer ? "Likely player stream" : item.source) + (host ? " · " + host : ""), details);
    if (!item.duration || !item.size) {
      text("p", "source", [!item.duration && "Duration unavailable", !item.size && "Size unavailable"].filter(Boolean).join(" · "), details);
    }
    if (item.problem) text("p", "", item.problem, details);
    if (item.kind === "hls") {
      const copy = text("button", "text-button", "Copy playlist URL", details);
      copy.onclick = () => navigator.clipboard.writeText(item.url).then(() => notify("Playlist URL copied."), e => notify(e.message));
    }
    if (item.hasNative) text("button", "text-button", "Download with yt-dlp", details).onclick = () => startInspected().catch(e => notify(e.message));
    $("results").append(card);
  }
}

async function scan() {
  scanning?.abort();
  const controller = new AbortController();
  scanning = controller;
  inspected = null;
  $("extractor").disabled = false;
  $("setup").hidden = true;
  $("rescan").disabled = true;
  $("status").textContent = "Scanning this page…";
  $("notice").hidden = true;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https?:\/\//.test(tab.url || "")) throw new Error("Open a website with a video to scan it.");
    $("site").textContent = new URL(tab.url).hostname;
    $("extractor").hidden = false;
    $("play").hidden = false;
    const key = "tab:" + tab.id;
    const state = (await chrome.storage.session.get(key))[key] || {};
    const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: scanFrame, args: [state.since || 0] });
    const ids = new Set(frames.map(f => f.documentId));
    const rows = frames.flatMap(f => (f.result?.rows || []).map(row => ({ ...row, documentId: f.documentId, frameUrl: f.result.url })));
    rows.push(...(state.rows || []).filter(row => ids.has(row.documentId)));
    browserItems = rankedCandidates(rows);
    render();
    const items = await enrichCandidates(browserItems, controller.signal);
    if (!controller.signal.aborted) { browserItems = associateStreams(items); render(); }
  } catch (error) {
    $("results").replaceChildren();
    $("status").textContent = error.message;
  } finally { if (!controller.signal.aborted && !$("play").disabled) $("rescan").disabled = false; }
}

$("rescan").addEventListener("click", scan);
$("play").addEventListener("click", async () => {
  const targetTab = tab.id;
  $("play").disabled = true;
  $("rescan").disabled = true;
  try {
    notify("Requesting playback and watching for media…");
    const result = await requestPlayback(targetTab);
    if (result !== "playing" && result !== "requested") {
      notify("Press Play on the page, then select Scan again. This player needs a manual click.");
      return;
    }
    await scan();
    notify("Rescanned after requesting playback. If the player is still loading, scan again once it starts.");
  } catch (error) { notify(error.message); }
  finally { $("play").disabled = false; $("rescan").disabled = false; }
});
$("extractor").addEventListener("click", async () => {
  const current = scanning;
  $("extractor").disabled = true;
  $("setup").hidden = true;
  notify("Looking up this page with your local yt-dlp helper…");
  try {
    const video = await chrome.runtime.sendNativeMessage("org.video.downloader", { action: "inspect", url: tab.url });
    if (current !== scanning) return;
    if (video?.type !== "video") throw new Error(video?.message || "Update the VidEO helper to scan from the toolbar.");
    inspected = video;
    render();
    const match = browserItems.some(i => i.kind === "file" && i.url === video.directUrl);
    notify(match ? "yt-dlp matched an existing file. Expand its details for the yt-dlp download option." : "yt-dlp found " + video.title + ".");
  } catch (error) {
    if (current !== scanning) return;
    const setup = /native messaging host|native host|specified native|^'id'$|unrecognized.*request|update the VidEO helper/i.test(error.message);
    $("setup").hidden = !setup;
    notify(setup ? "Install or update the local yt-dlp helper to scan this page." : error.message);
  } finally { if (current === scanning) $("extractor").disabled = false; }
});
$("install").textContent = "python native/install.py " + chrome.runtime.id;
scan();
