import { associateStreams, fileExtension, formatBytes, rankedCandidates, safeName } from "./catalog.js";
import { scanFrame, saveBlob } from "./discovery.js";
import { readPlaylist } from "./hls.js";

const $ = id => document.getElementById(id);
let tab, scanning;
const labels = { hls: "HLS", dash: "DASH", blob: "Local blob", stream: "Streaming player", file: "Video file" };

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
async function openTransfer(kind, url, title) {
  const id = crypto.randomUUID();
  const key = "job:" + id;
  await chrome.storage.local.set({ [key]: { id, kind, url, title, created: Date.now(), state: "new" } });
  try { await chrome.tabs.create({ url: chrome.runtime.getURL("transfer.html") + "#" + id }); }
  catch (error) { await chrome.storage.local.remove(key); throw error; }
}
async function download(item) {
  const title = displayName(item);
  if (["hls", "dash", "stream"].includes(item.kind)) {
    const page = /^https?:\/\//.test(item.frameUrl) ? item.frameUrl : tab.url;
    await openTransfer(item.kind, item.kind === "stream" ? page : item.url, title);
    return;
  }
  const ext = fileExtension(item);
  const name = safeName(title);
  const filename = ext && !name.toLowerCase().endsWith("." + ext) ? name + "." + ext : name;
  if (item.kind === "blob") {
    await chrome.storage.session.set({ ["blob:" + item.url]: { time: Date.now(), title } });
    await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [item.documentId] },
      func: saveBlob, args: [item.url, filename] });
    notify("Download requested from the player.");
  } else {
    const reply = await chrome.runtime.sendMessage({ action: "direct", url: item.url, filename: ext ? filename : "", title });
    if (!reply?.ok) throw new Error(reply?.message || "Chrome could not start the download.");
    notify("Download started. Check Chrome Downloads for progress.");
  }
}

function render(rows) {
  const items = rankedCandidates(rows);
  const best = items.find(i => i.kind !== "stream" && !i.problem);
  $("results").replaceChildren();
  $("status").textContent = items.length ? items.length + (items.length === 1 ? " source found" : " sources found") :
    "No video found yet. Play the video, then scan again.";
  for (const item of items) {
    const card = document.createElement("article");
    const text = (tag, cls, value, parent = card) => {
      const el = document.createElement(tag); el.className = cls; el.textContent = value; parent.append(el); return el;
    };
    if (item === best) {
      card.className = "best";
      text("p", "eyebrow", "Recommended");
    }
    text("h2", "", displayName(item));
    const format = item.kind === "file" && fileExtension(item) ? fileExtension(item).toUpperCase() : labels[item.kind];
    text("p", "details", [format, item.height && item.height + "p",
      item.size ? (item.estimated ? "≈ " : "") + formatBytes(item.size) : "",
      item.duration && Math.round(item.duration) + " s"].filter(Boolean).join(" · "));
    if (item.problem) text("p", "details", item.problem);
    const controls = text("div", "row-top", "");
    const host = new URL(item.url.startsWith("blob:") ? item.url.slice(5) : item.url, tab.url).hostname;
    text("span", "source", (item.likelyPlayer ? "Likely player stream" : item.source) + (host ? " · " + host : ""), controls);
    const button = text("button", item === best ? "" : "quiet",
      item.kind === "stream" || item.kind === "dash" ? "Open extractor" : item.kind === "hls" ? "Open stream" : "Download", controls);
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await download(item); } catch (error) { notify(error.message); }
      finally { button.disabled = false; }
    });
    $("results").append(card);
  }
}

async function scan() {
  scanning?.abort();
  const controller = new AbortController();
  scanning = controller;
  $("rescan").disabled = true;
  $("status").textContent = "Scanning this page…";
  $("notice").hidden = true;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https?:\/\//.test(tab.url || "")) throw new Error("Open a website with a video to scan it.");
    $("site").textContent = new URL(tab.url).hostname;
    $("extractor").hidden = false;
    const key = "tab:" + tab.id;
    const state = (await chrome.storage.session.get(key))[key] || {};
    const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: scanFrame, args: [state.since || 0] });
    const ids = new Set(frames.map(f => f.documentId));
    const rows = frames.flatMap(f => (f.result?.rows || []).map(row => ({ ...row, documentId: f.documentId, frameUrl: f.result.url })));
    rows.push(...(state.rows || []).filter(row => ids.has(row.documentId)));
    const items = rankedCandidates(rows);
    render(items);
    // Inspect a bounded number of playlists. The initial results remain usable while they load.
    const children = new Set();
    await Promise.all(items.filter(i => i.kind === "hls").slice(0, 6).map(async item => {
      try {
        const plan = await readPlaylist(item.url, controller.signal);
        if (plan.variants) {
          const top = plan.variants[0];
          for (const v of plan.variants) children.add(v.url);
          for (const url of plan.renditions) children.add(url);
          item.height = top.height || item.height;
          item.bitrate = top.bitrate;
          if (top.bitrate && item.duration) { item.size = top.bitrate * item.duration / 8; item.estimated = true; }
        } else item.duration = plan.duration;
      } catch (error) { item.problem = error.message; }
    }));
    if (!controller.signal.aborted) render(associateStreams(items.filter(item => !children.has(item.url))));
  } catch (error) {
    $("results").replaceChildren();
    $("status").textContent = error.message;
  } finally { if (!controller.signal.aborted) $("rescan").disabled = false; }
}

$("rescan").addEventListener("click", scan);
$("extractor").addEventListener("click", () => openTransfer("site", tab.url, tab.title).catch(e => notify(e.message)));
scan();
