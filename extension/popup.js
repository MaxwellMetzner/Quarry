import { associateStreams, compareCandidates, fileExtension, formatBytes, formatDuration, groupCandidates, rankedCandidates, recommendationReason, safeName, sourcePage } from "./catalog.js";
import { saveBlob } from "./discovery.js";
import { enrichCandidates } from "./metadata.js";
import { cookieSite, siteCookies } from "./site-cookies.js";
import { scanTab } from "./scan.js";
import { requestPlayback } from "./playback.js";

const $ = id => document.getElementById(id);
const sourceTabId = Number(location.hash.match(/^#tab=(\d+)$/)?.[1]);
let tab, scanning, inspected, pageState = {}, browserItems = [];
const choices = new Map();
const optionId = item => JSON.stringify([item.kind, item.url, item.variantUrl, item.audioUrls, item.bitrate]);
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
  try { await chrome.tabs.create({ windowId: tab.windowId, url: chrome.runtime.getURL("transfer.html") + "#" + id }); }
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
    await openTransfer(item.kind, item.kind === "stream" ? page : item.url, title, { autoStart: item.kind !== "hls", variantUrl: item.variantUrl || null,
      audioUrls: item.audioUrls, variantBitrate: item.bitrate });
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
  const groups = groupCandidates(associateStreams(rankedCandidates(items), pageState.selected, pageState.probe));
  for (const g of groups) g.active = g.options.find(o => optionId(o) === choices.get(g.key)) || g.options[0];
  groups.sort((a, b) => compareCandidates(a.active, b.active));
  const eligible = groups.map(g => g.active).filter(i => i.kind !== "stream" && !i.problem &&
    (!pageState.selected || ["selected", "likely"].includes(i.match)));
  const [best, runner] = eligible;
  const expanded = new Set([...$("results").querySelectorAll("details[open]")].map(el => el.parentElement.dataset.source));
  $("results").replaceChildren();
  $("status").textContent = groups.length ? groups.length + (groups.length === 1 ? " result found" : " results found") :
    "No video found yet. Try Play & scan to load the player.";
  if (pageState.selected && groups.length && !best) {
    $("status").textContent += " · No clear download for the picked player. Try Play & scan this player.";
  }
  for (const group of groups) {
    const item = group.active;
    const recommended = item === best;
    const card = document.createElement("article");
    card.dataset.source = group.key;
    const text = (tag, cls, value, parent = card) => {
      const el = document.createElement(tag); el.className = cls; el.textContent = value; parent.append(el); return el;
    };
    const heading = text("div", "source-heading", "");
    const name = text("h2", "", displayName(item), heading);
    name.title = name.textContent;
    if (recommended) { card.className = "best"; text("span", "pick", "Recommended", heading); }
    const format = item.kind === "file" && fileExtension(item) ? fileExtension(item).toUpperCase() : labels[item.kind];
    const meta = [format, item.height && item.height + "p", formatDuration(item.duration),
      item.size ? (item.estimated ? "≈ " : "") + formatBytes(item.size) : ""].filter(Boolean).join(" · ");
    const host = new URL(item.url.startsWith("blob:") ? item.url.slice(5) : item.url, tab.url).hostname;
    const button = text("button", recommended ? "" : "quiet",
      item.kind === "stream" || item.kind === "dash" ? "Use yt-dlp" : item.kind === "hls" ? "Open stream" : "Download");
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await download(item); } catch (error) { notify(error.message); }
      finally { button.disabled = false; }
    });
    if (group.options.length > 1) {
      const quality = text("select", "quality-choice", "");
      quality.setAttribute("aria-label", "Quality for " + name.textContent);
      const names = group.options.map(o => [o.height && o.height + "p", o.bitrate && +(o.bitrate / 1000000).toFixed(2) + " Mbps",
        o.kind === "file" ? fileExtension(o)?.toUpperCase() : labels[o.kind], o.separate && "Separate tracks"].filter(Boolean).join(" · "));
      for (const [index, o] of group.options.entries()) {
        const label = names[index] || "Source";
        const suffix = names.indexOf(names[index]) !== names.lastIndexOf(names[index]) ? " · Option " + (index + 1) : "";
        quality.add(new Option(label + suffix, optionId(o)));
      }
      quality.value = optionId(item);
      quality.onchange = () => {
        choices.set(group.key, quality.value);
        render();
        [...$("results").children].find(c => c.dataset.source === group.key)?.querySelector("select")?.focus();
      };
    }
    const reason = recommended ? recommendationReason(best, runner) :
      ({ selected: "Declared by the player you picked", likely: "Likely player match", possible: "Possible player match" })[item.match];
    if (reason) text("p", "reason", reason);
    if (pageState.watch && group.options.some(o => pageState.watch.found.includes(o.url) || pageState.watch.found.includes(o.variantUrl)))
      text("p", "reason", "Found while watching");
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
  $("cookie-retry").hidden = true;
  $("extractor").disabled = false;
  $("setup").hidden = true;
  $("rescan").disabled = true;
  $("status").textContent = "Scanning this page…";
  $("notice").hidden = true;
  try {
    tab = Number.isInteger(sourceTabId) ? await chrome.tabs.get(sourceTabId) :
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (!tab || !/^https?:\/\//.test(tab.url || "")) throw new Error("Open a website with a video to scan it.");
    $("site").textContent = new URL(tab.url).hostname;
    $("extractor").hidden = false;
    $("play").hidden = false;
    const result = await scanTab(tab.id);
    if (controller.signal.aborted) return;
    pageState = result.state;
    $("tools").hidden = false;
    $("clear").hidden = !pageState.selected;
    $("selection").hidden = !pageState.selected;
    $("selection").textContent = pageState.selected ? "Picked player · " + pageState.selected.title : "";
    $("play").textContent = pageState.selected ? "Play & scan this player" : "Play & scan";
    $("watch").textContent = pageState.watch ? "Stop watching (" + pageState.watch.found.length + " found)" : "Watch while I press Play";
    browserItems = result.items;
    render();
    const items = await enrichCandidates(browserItems, controller.signal);
    if (!controller.signal.aborted) { browserItems = items; render(); }
  } catch (error) {
    if (controller.signal.aborted) return;
    $("results").replaceChildren();
    $("status").textContent = error.message;
  } finally { if (!controller.signal.aborted && !$("play").disabled) $("rescan").disabled = false; }
}

async function mode(action, fields = {}) {
  const result = await chrome.runtime.sendMessage({ action, tabId: tab.id, ...fields });
  if (!result?.ok) throw new Error(result?.message || "The page changed. Scan again.");
}
function pageAction(id, run) {
  $(id).onclick = async () => {
    $(id).disabled = true;
    try { await run(); } catch (error) { notify(error.message); }
    finally { $(id).disabled = false; }
  };
}
pageAction("pick", async () => { await mode("pick"); window.close(); });
pageAction("clear", async () => { await mode("clearPick"); await scan(); });
pageAction("watch", async () => {
  if (pageState.watch) { await mode("stopWatch"); await scan(); }
  else { await mode("armWatch", { baseline: browserItems.flatMap(i => [i.url, ...(i.variants || []).map(v => v.url)]) }); window.close(); }
});
$("rescan").addEventListener("click", scan);
$("play").addEventListener("click", async () => {
  const targetTab = tab.id;
  $("play").disabled = true;
  $("rescan").disabled = true;
  try {
    notify("Requesting playback and watching for media…");
    if (pageState.selected) await mode("probe");
    const result = await requestPlayback(targetTab, pageState.selected);
    if (result !== "playing" && result !== "requested") {
      notify("Press Play on the page, then select Scan again. This player needs a manual click.");
      return;
    }
    await scan();
    notify("Rescanned after requesting playback. If the player is still loading, scan again once it starts.");
  } catch (error) { notify(error.message); }
  finally { $("play").disabled = false; $("rescan").disabled = false; }
});
async function inspectSite(authenticated = false) {
  const current = scanning;
  $("extractor").disabled = true;
  $("setup").hidden = true;
  $("cookie-retry").hidden = true;
  notify("Looking up this page with your local yt-dlp helper…");
  try {
    const url = tab.url;
    const cookies = authenticated ? await siteCookies(url, url) : null;
    const video = await chrome.runtime.sendNativeMessage("org.video.downloader", { action: "inspect", url, ...(cookies && { cookies }) });
    if (current !== scanning) return;
    if (video?.type === "auth_required" && !authenticated && cookieSite(url, url)) {
      $("cookie-retry").textContent = "Retry with cookies from " + new URL(url).hostname;
      $("cookie-retry").hidden = false;
      notify("yt-dlp needs a signed-in session. Retry to share this site's cookies with the local helper for this lookup.");
      return;
    }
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
}
$("extractor").onclick = () => inspectSite();
$("cookie-retry").onclick = () => inspectSite(true);
$("install").textContent = "python native/install.py " + chrome.runtime.id;
if (Number.isInteger(sourceTabId)) {
  document.body.classList.add("detached");
  chrome.tabs.onRemoved.addListener(id => { if (id === sourceTabId) window.close(); });
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (id === sourceTabId && (change.url || change.status === "loading")) window.close();
  });
}
scan();
