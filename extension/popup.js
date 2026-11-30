import { associateStreams, compareCandidates, fileExtension, formatBytes, formatDuration, groupCandidates, rankedCandidates, recommendationReason, videoFilename, sourcePage } from "./catalog.js";
import { addHelperFormats, helperSetupError, indexSources, preferredCaption } from "./helper-results.js";
import { saveBlob } from "./discovery.js";
import { enrichCandidates } from "./metadata.js";
import { cookieSite, siteCookies } from "./site-cookies.js";
import { scanTab } from "./scan.js";
import { requestPlayback } from "./playback.js";
import { qualityMenu } from "./quality-menu.js";
import { resetImageScan, scanImages } from "./images/popup.js";

const $ = id => document.getElementById(id);
const sourceTabId = Number(location.hash.match(/^#tab=(\d+)$/)?.[1]);
let tab, scanning, pageState = {}, browserItems = [], hashes = new Map(), preferences = {};
let view = "videos";
let inspectorState = {};
const choices = new Map();
const optionId = item => JSON.stringify([item.kind, item.url, item.variantUrl, item.audioUrls, item.bitrate, item.videoFormatId]);
const labels = { hls: "HLS", dash: "DASH", blob: "Blob", stream: "Player", file: "Video file", native: "yt-dlp" };

function displayName(item) {
  if (item.title) return item.title;
  let path = new URL(item.url).pathname.split("/").pop();
  try { path = decodeURIComponent(path); } catch { /* Keep the encoded name. */ }
  return path && path.length <= 80 ? path : tab.title || "Video";
}
function notify(message) {
  const notice = $(view === "images" ? "image-notice" : "notice");
  notice.textContent = message;
  notice.hidden = false;
}
async function openTransfer(kind, url, title, selection = {}) {
  const id = crypto.randomUUID();
  const key = "job:" + id;
  await chrome.storage.session.set({ [key]: { id, kind, url, title, page: sourcePage(tab.url, tab.title),
    created: Date.now(), state: "new", ...selection } });
  try { await chrome.tabs.create({ windowId: tab.windowId, url: chrome.runtime.getURL("transfer.html") + "#" + id }); }
  catch (error) { await chrome.storage.session.remove(key); throw error; }
}
async function download(item, qualityChosen) {
  const title = displayName(item);
  if (item.kind === "native") {
    const caption = preferredCaption(pageState.lookup?.video, preferences);
    await openTransfer("site", item.url, title, { formatId: item.formatId, videoId: item.videoId, caption, autoStart: true });
    return;
  }
  if (["hls", "dash", "stream"].includes(item.kind)) {
    const page = /^https?:\/\//.test(item.frameUrl) ? item.frameUrl : tab.url;
    await openTransfer(item.kind, item.kind === "stream" ? page : item.url, title, { autoStart: item.kind !== "hls" || qualityChosen, variantUrl: item.variantUrl || null,
      audioUrls: item.audioUrls, variantBitrate: item.bitrate });
    return;
  }
  const ext = fileExtension(item);
  const filename = videoFilename(item, title);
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
  const groups = groupCandidates(associateStreams(rankedCandidates(browserItems), pageState.selected, pageState.probe));
  addHelperFormats(groups, pageState.lookup, hashes, preferences);
  for (const g of groups) g.active = g.options.find(o => optionId(o) === choices.get(g.key)) || g.options[0];
  groups.sort((a, b) => compareCandidates(a.active, b.active, preferences.audio));
  const eligible = groups.map(g => g.active).filter(i => i.kind !== "stream" && !i.problem &&
    (!pageState.selected || ["selected", "likely"].includes(i.match)));
  const [best, runner] = eligible;
  const expanded = new Set([...$("results").querySelectorAll("details[open]")].map(el => el.parentElement.dataset.source));
  $("results").replaceChildren();
  $("status").textContent = groups.length ? groups.length + (groups.length === 1 ? " result found" : " results found") :
    "No video found yet. Open Player tools and choose Play & scan to load the player.";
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
    const qualityChosen = group.options.length > 1 && !item.problem;
    const button = text("button", recommended ? "" : "quiet", qualityChosen ? "Download" :
      item.kind === "stream" || item.kind === "dash" ? "Use yt-dlp" : item.kind === "hls" ? "Open stream" : "Download");
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await download(item, qualityChosen); } catch (error) { notify(error.message); }
      finally { button.disabled = false; }
    });
    if (group.options.length > 1) {
      const options = group.options.map(o => ({ id: optionId(o), label: [o.height && o.height + "p", o.bitrate && +(o.bitrate / 1000000).toFixed(2) + " Mbps",
        o.kind === "file" ? fileExtension(o)?.toUpperCase() : labels[o.kind], o.kind === "native" && o.ext?.toUpperCase(),
        o.codec, o.language, o.size && (o.estimated ? "≈ " : "") + formatBytes(o.size),
        o.track ? "Merge audio" : o.videoOnly ? "Video only" : o.separate && "Separate tracks"].filter(Boolean).join(" · ") || "Source" }));
      card.append(qualityMenu(name.textContent, options, optionId(item), value => {
        choices.set(group.key, value);
        const picked = group.options.find(o => optionId(o) === value);
        if (picked?.kind === "native" && picked.language && !picked.videoOnly) remember({ audio: picked.language });
        render();
        [...$("results").children].find(c => c.dataset.source === group.key)?.querySelector("select")?.focus();
      }));
    }
    if (item.kind === "native") {
      const video = pageState.lookup.video;
      function trackMenu(label, options, value, change) {
        const row = text("label", "track-choice", label);
        const select = text("select", "", "", row);
        for (const [id, name] of options) select.add(new Option(name, id));
        select.value = value;
        select.onchange = () => { remember(change(select.value)); render(); };
      }
      if (item.videoOnly && video.audio?.length) {
        const languages = [...new Set(video.audio.map(a => a.language).filter(Boolean))];
        if (languages.length) trackMenu("Audio", [["", "Default audio"], ...languages.map(l => [l, l])],
          languages.includes(preferences.audio) ? preferences.audio : "", audio => ({ audio }));
      } else if (item.language) {
        const muxed = group.options.filter(o => o.kind === "native" && !o.videoOnly && o.language);
        const languages = [...new Set(muxed.map(o => o.language))];
        if (languages.length > 1) trackMenu("Audio", languages.map(l => [l, l]), item.language, audio => {
          const options = muxed.filter(o => o.language === audio);
          const equivalent = options.find(o => o.height === item.height && o.ext === item.ext) ||
            options.find(o => o.height === item.height) || options[0];
          choices.set(group.key, optionId(equivalent));
          return { audio };
        });
      }
      if (video.captions?.length) {
        const value = c => c ? (c.automatic ? "auto:" : "") + c.language : "";
        trackMenu("Captions", [["", "Off"], ...video.captions.map(c =>
          [value(c), c.language + (c.automatic ? " (automatic)" : "")])], value(preferredCaption(video, preferences)),
          id => ({ caption: id.replace(/^auto:/, ""), captionAutomatic: id.startsWith("auto:") }));
      }
    }
    const reason = recommended ? recommendationReason(best, runner, preferences.audio) :
      ({ selected: "Declared by the player you picked", likely: "Likely player match", possible: "Possible player match" })[item.match];
    if (reason) text("p", "reason", reason);
    if (pageState.watch && group.options.some(o => pageState.watch.found.includes(o.url) || pageState.watch.found.includes(o.variantUrl)))
      text("p", "reason", "Found while watching");
    const details = text("details", "source-details", "");
    details.open = expanded.has(card.dataset.source);
    text("summary", "", meta, details);
    text("p", "source", (item.likelyPlayer ? "Likely player stream" : item.source) + (host ? " · " + host : ""), details);
    if (item.track) text("p", "", "Downloads separate audio and merges it with the video.", details);
    else if (item.videoOnly) text("p", "", "This format has video only.", details);
    if (!item.duration || !item.size) {
      text("p", "source", [!item.duration && "Duration unavailable", !item.size && "Size unavailable"].filter(Boolean).join(" · "), details);
    }
    if (item.problem) text("p", "", item.problem, details);
    if (item.kind === "hls") {
      const copy = text("button", "text-button", "Copy playlist URL", details);
      copy.onclick = () => navigator.clipboard.writeText(item.url).then(() => notify("Playlist URL copied."), e => notify(e.message));
    }
    $("results").append(card);
  }
}

async function scan() {
  scanning?.abort();
  const controller = new AbortController();
  scanning = controller;
  const indexed = new Map();
  hashes = indexed;
  $("cookie-retry").hidden = true;
  $("open-embed").hidden = true;
  $("extractor").disabled = false;
  $("setup").hidden = true;
  $("rescan").disabled = true;
  $("select-element").disabled = true;
  $("status").textContent = "Scanning this page…";
  $("notice").hidden = true;
  try {
    tab = Number.isInteger(sourceTabId) ? await chrome.tabs.get(sourceTabId) :
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (!tab || !/^https?:\/\//.test(tab.url || "")) throw new Error("Open a website with a video to scan it.");
    if (controller.signal.aborted) return;
    $("select-element").disabled = false;
    $("site").textContent = new URL(tab.url).hostname;
    $("extractor").hidden = false;
    $("play").hidden = false;
    await mode("syncLookup");
    preferences = (await chrome.storage.local.get("trackPreferences")).trackPreferences || {};
    const result = await scanTab(tab.id);
    await indexSources(result.items, indexed);
    if (controller.signal.aborted) return;
    const key = "tab:" + tab.id;
    const latest = (await chrome.storage.session.get(key))[key];
    if (controller.signal.aborted) return;
    pageState = { ...result.state, lookup: latest?.lookup };
    showLookup();
    $("tools").hidden = false;
    $("clear").hidden = !pageState.selected;
    $("selection").hidden = !pageState.selected;
    $("selection").textContent = pageState.selected ? "Picked player · " + pageState.selected.title : "";
    $("play").textContent = pageState.selected ? "Play & scan this player" : "Play & scan";
    $("watch").textContent = pageState.watch ? "Stop watching (" + pageState.watch.found.length + " found)" : "Watch while I press Play";
    browserItems = result.items;
    render();
    const items = await enrichCandidates(browserItems, controller.signal);
    await indexSources(items, indexed);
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
pageAction("select-element", async () => { await mode(view === "images" ? "toggleImages" : "toggleVideoInspector"); window.close(); });
pageAction("clear", async () => { await mode("clearPick"); await scan(); });
pageAction("watch", async () => {
  if (pageState.watch) { await mode("stopWatch"); await scan(); }
  else { await mode("armWatch", { baseline: browserItems.flatMap(i => [i.url, ...(i.variants || []).map(v => v.url)]) }); window.close(); }
});
$("rescan").addEventListener("click", () => view === "images" ? scanImages(tab) : scan());
$("play").addEventListener("click", async () => {
  const targetTab = tab.id;
  $("play").disabled = true;
  $("rescan").disabled = true;
  try {
    notify("Requesting playback and watching for media…");
    if (pageState.selected) await mode("probe");
    const result = await requestPlayback(targetTab, pageState.selected);
    if (result !== "playing" && result !== "requested") {
      notify("Press Play on the page, then select Scan page. This player needs a manual click.");
      return;
    }
    await scan();
    notify("Rescanned after requesting playback. If the player is still loading, scan again once it starts.");
  } catch (error) { notify(error.message); }
  finally { $("play").disabled = false; if (view === "videos") $("rescan").disabled = false; }
});
function remember(changes) {
  preferences = { ...preferences, ...changes };
  chrome.storage.local.set({ trackPreferences: preferences }).catch(e => notify(e.message));
}

function showLookup() {
  const lookup = pageState.lookup;
  $("extractor").textContent = pageState.selected ? "Find more options for this player" : "Find with yt-dlp";
  $("extractor").disabled = lookup?.status === "running";
  const host = lookup && cookieSite(tab.url, lookup.url);
  $("cookie-retry").hidden = !(host && lookup.status === "auth_required");
  $("cookie-retry").textContent = "Retry with cookies from " + host;
  const openEmbed = lookup?.status === "auth_required" && lookup.scope === "embed" && !host;
  $("open-embed").hidden = !openEmbed;
  if (openEmbed) $("open-embed").href = lookup.url;
  else $("open-embed").removeAttribute("href");
  $("setup").hidden = !helperSetupError(lookup?.message || "");
  if (!lookup) return;
  const target = new URL(lookup.url).hostname;
  if (lookup.status === "running") notify("Looking up " + target + " with yt-dlp… You can close this popup.");
  else if (lookup.status === "done") {
    const context = { embed: "the picked frame", media: "the picked player's source", page: "the source page" }[lookup.scope];
    notify("yt-dlp found “" + lookup.video.title + "” via " + context + " (" + target + ").");
  }
  else notify(lookup.message);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "session" || !tab) return;
  const change = changes["tab:" + tab.id];
  if (change) { inspectorState = change.newValue || {}; showInspectorState(); }
  if (view === "images") {
    if (change && change.oldValue?.page !== change.newValue?.page) {
      chrome.tabs.get(tab.id).then(current => { tab = current; if (view === "images") scanImages(tab); }).catch(() => {});
    }
    return;
  }
  if (change && (change.oldValue?.page !== change.newValue?.page ||
      change.oldValue?.selected?.documentId !== change.newValue?.selected?.documentId ||
      change.oldValue?.selected?.playerId !== change.newValue?.selected?.playerId)) {
    scan();
    return;
  }
  if (!change || (change.oldValue?.lookup?.id === change.newValue?.lookup?.id &&
      change.oldValue?.lookup?.status === change.newValue?.lookup?.status)) return;
  pageState.lookup = change.newValue?.lookup;
  showLookup();
  render();
});

async function inspectSite(authenticated = false) {
  const selected = pageState.selected, lookup = pageState.lookup;
  $("extractor").disabled = true;
  $("cookie-retry").hidden = true;
  try {
    const cookies = authenticated ? await siteCookies(tab.url, lookup.url) : null;
    const declared = selected ? browserItems.filter(i => i.documentId === selected.documentId &&
      i.playerId === selected.playerId && ["file", "hls", "dash"].includes(i.kind)) : [];
    const media = declared.find(i => ["hls", "dash"].includes(i.kind)) || declared[0];
    await mode("inspect", { page: tab.url, playerId: selected?.playerId || "", documentId: selected?.documentId || "",
      mediaUrl: media?.url, mediaHashes: declared.flatMap(i => [i.url, ...(i.variants || []).map(v => v.url)]).map(u => hashes.get(u)).filter(Boolean),
      multiplePlayers: selected && browserItems.some(i => i.documentId === selected.documentId && i.playerId && i.playerId !== selected.playerId),
      ...(cookies && { retryId: lookup.id, cookies }) });
  } catch (error) { showLookup(); notify(error.message); }
  finally { $("extractor").disabled = pageState.lookup?.status === "running"; }
}
$("extractor").onclick = () => inspectSite();
$("cookie-retry").onclick = () => inspectSite(true);
$("check-helper").onclick = async () => {
  $("check-helper").disabled = true;
  const report = $("helper-report");
  report.textContent = "Contacting the local helper…";
  try {
    const result = await chrome.runtime.sendNativeMessage("org.video.downloader", { action: "setup" });
    if (result?.type !== "setup") {
      report.textContent = "The registered helper uses an older protocol. Rerun the registration command below.";
      $("setup").hidden = false;
      return;
    }
    const lines = ["Helper connected", result.ytDlp ? "yt-dlp " + result.ytDlp : "Install yt-dlp in the helper's Python environment."];
    lines.push(result.ffmpeg ? "FFmpeg available" : "Install FFmpeg on PATH for merging tracks.");
    lines.push(result.ffprobe ? "ffprobe available" : "Install ffprobe on PATH for media inspection.");
    report.textContent = lines.join(" · ");
    $("setup").hidden = !!result.ytDlp;
  } catch (error) {
    report.textContent = helperSetupError(error.message) ? "Install or register the local helper using the commands below." : error.message;
    $("setup").hidden = false;
  } finally { $("check-helper").disabled = false; }
};
$("install").textContent = "python native/install.py " + chrome.runtime.id;
if (Number.isInteger(sourceTabId)) {
  document.body.classList.add("detached");
  chrome.tabs.onRemoved.addListener(id => { if (id === sourceTabId) window.close(); });
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (id === sourceTabId && (change.url || change.status === "loading")) window.close();
  });
}
function showInspectorState() {
  const active = view === "images" ? inspectorState.imageMode : inspectorState.picker?.mode === "inspect";
  $("select-element").textContent = active ? "Close inspector" : "Select element";
}
async function showView(next, persist = true) {
  view = next;
  const images = next === "images";
  $("media-heading").textContent = images ? "Page images" : "Page videos";
  showInspectorState();
  $("images-view").setAttribute("aria-pressed", String(images));
  $("videos-view").setAttribute("aria-pressed", String(!images));
  $("video-panel").hidden = $("video-footer").hidden = images;
  $("image-panel").hidden = !images;
  if (persist && tab) mode("setView", { view: next }).catch(e => notify(e.message));
  if (images) {
    scanning?.abort();
    return scanImages(tab);
  }
  resetImageScan();
  return scan();
}
$("videos-view").onclick = () => showView("videos");
$("images-view").onclick = () => showView("images");
async function openPopup() {
  tab = Number.isInteger(sourceTabId) ? await chrome.tabs.get(sourceTabId) :
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const key = "tab:" + tab?.id;
  const [session, prefs] = await Promise.all([chrome.storage.session.get(key), chrome.storage.local.get("mediaView")]);
  const state = session[key];
  $("site").textContent = tab?.url ? new URL(tab.url).hostname || (tab.url.startsWith("file:") ? "Local file" : "") : "";
  inspectorState = state || {};
  $("videos-view").disabled = $("images-view").disabled = false;
  const activeView = state?.imageMode ? "images" : state?.picker ? "videos" : null;
  await showView(activeView || prefs.mediaView || state?.view || (tab?.url?.startsWith("file:") ? "images" : "videos"), false);
}
openPopup().catch(error => notify(error.message));
