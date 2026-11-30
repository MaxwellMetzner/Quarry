import { associateStreams, compareCandidates, fileExtension, formatBytes, formatDuration, groupCandidates, rankedCandidates, recommendationReason, videoFilename, sourcePage } from "./catalog.js";
import { addHelperFormats, helperSetupError, indexSources, preferredCaption } from "./helper-results.js";
import { saveBlob } from "./discovery.js";
import { enrichCandidates } from "./metadata.js";
import { cookieSite, siteCookies } from "./site-cookies.js";
import { scanTab } from "./scan.js";
import { requestPlayback } from "./playback.js";
import { qualityMenu } from "./quality-menu.js";
import { resultCard } from "./result-card.js";
import { resetImageScan, scanImages } from "./images/popup.js";

const $ = id => document.getElementById(id);
const sourceTabId = Number(location.hash.match(/^#tab=(\d+)$/)?.[1]);
const detached = Number.isInteger(sourceTabId);
let tab, scanning, pageState = {}, browserItems = [], hashes = new Map(), preferences = {};
let view = "videos";
let inspectorState = {};
let viewRevision = 0, scopedResults = false, idle = false;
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
  const groups = groupCandidates(associateStreams(rankedCandidates(browserItems), pageState.selected, pageState.probe, !scopedResults));
  addHelperFormats(groups, pageState.lookup, hashes, preferences);
  for (const g of groups) g.active = g.options.find(o => optionId(o) === choices.get(g.key)) || g.options[0];
  groups.sort((a, b) => compareCandidates(a.active, b.active, preferences.audio));
  const eligible = groups.map(g => g.active).filter(i => i.kind !== "stream" && !i.problem &&
    (!pageState.selected || ["selected", "likely"].includes(i.match)));
  const [best, runner] = eligible;
  const expanded = new Set([...$("results").querySelectorAll("details[open]")].map(el => el.closest("article").dataset.source));
  $("results").replaceChildren();
  $("status").textContent = groups.length ? groups.length + (groups.length === 1 ? " result found" : " results found") :
    scopedResults ? "No source loaded for this player. Try Play & scan this player or choose Scan page." :
      "No video found yet. Open Player tools and choose Play & scan to load the player.";
  if (pageState.selected && groups.length && !best) {
    $("status").textContent += " · No clear download for the picked player. Try Play & scan this player.";
  }
  for (const group of groups) {
    const item = group.active;
    const recommended = item === best;
    const title = displayName(item);
    const { card, action: button, info } = resultCard(title, recommended);
    card.dataset.source = group.key;
    const text = (tag, cls, value, parent = info) => {
      const el = document.createElement(tag); el.className = cls; el.textContent = value; parent.append(el); return el;
    };
    const format = item.kind === "file" && fileExtension(item) ? fileExtension(item).toUpperCase() : labels[item.kind];
    const meta = [format, item.height && item.height + "p", formatDuration(item.duration),
      item.size ? (item.estimated ? "≈ " : "") + formatBytes(item.size) : ""].filter(Boolean).join(" · ");
    const host = new URL(item.url.startsWith("blob:") ? item.url.slice(5) : item.url, tab.url).hostname;
    const qualityChosen = group.options.length > 1 && !item.problem;
    if (!qualityChosen && (item.kind === "stream" || item.kind === "dash")) button.textContent = "Use yt-dlp";
    else if (!qualityChosen && item.kind === "hls") button.textContent = "Open stream";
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
      info.append(qualityMenu(title, options, optionId(item), value => {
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
    const details = text("details", "result-meta source-details", "");
    info.prepend(details);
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

async function scan(selected = null) {
  scanning?.abort();
  const controller = new AbortController();
  scanning = controller;
  scopedResults = !!selected;
  idle = false;
  const indexed = new Map();
  hashes = indexed;
  $("cookie-retry").hidden = true;
  $("open-embed").hidden = true;
  $("extractor").disabled = false;
  $("setup").hidden = true;
  $("rescan").disabled = true;
  $("media-heading").textContent = selected ? "Selected player" : "Page videos";
  $("status").textContent = selected ? "Reading the selected player…" : "Scanning this page…";
  $("notice").hidden = true;
  try {
    if (!tab || !/^https?:\/\//.test(tab.url || "")) throw new Error("Open a website with a video to scan it.");
    if (controller.signal.aborted) return;
    $("select-element").disabled = false;
    $("site").textContent = new URL(tab.url).hostname;
    $("extractor").hidden = false;
    $("play").hidden = false;
    await mode("syncLookup");
    if (controller.signal.aborted) return;
    const result = await scanTab(tab.id, { selected, signal: controller.signal });
    if (controller.signal.aborted) return;
    await indexSources(result.items, indexed);
    const key = "tab:" + tab.id;
    const latest = (await chrome.storage.session.get(key))[key];
    if (controller.signal.aborted) return;
    pageState = { ...result.state, lookup: latest?.lookup };
    showLookup();
    showVideoTools();
    browserItems = result.items;
    render();
    const items = await enrichCandidates(browserItems, controller.signal);
    if (controller.signal.aborted) return;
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
function setInspector(enabled, media = view) {
  return mode(media === "images" ? "toggleImages" : "toggleVideoInspector", { enabled });
}
pageAction("select-element", async () => {
  await setInspector(true);
  if (detached) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  window.close();
});
pageAction("stop-inspector", () => setInspector(false));
pageAction("clear", () => mode("clearPick"));
pageAction("watch", async () => {
  if (pageState.watch) {
    await mode("stopWatch");
    pageState.watch = null;
    showVideoTools();
    if (!idle) render();
  } else {
    await setInspector(false);
    await mode("armWatch", { baseline: browserItems.flatMap(i => [i.url, ...(i.variants || []).map(v => v.url)]) });
    window.close();
  }
});
$("rescan").onclick = async () => {
  const revision = viewRevision;
  $("rescan").disabled = true;
  try {
    await setInspector(false);
    if (revision !== viewRevision) return;
    if (view === "images") {
      idle = false;
      $("media-heading").textContent = "Page images";
      $("image-settings").hidden = false;
      await scanImages(tab);
    } else await scan();
  } catch (error) {
    if (revision === viewRevision) { notify(error.message); $("rescan").disabled = false; }
  }
};
$("play").addEventListener("click", async () => {
  const targetTab = tab.id;
  const revision = viewRevision, selected = pageState.selected;
  $("play").disabled = true;
  $("rescan").disabled = true;
  try {
    await setInspector(false);
    if (revision !== viewRevision) return;
    notify("Requesting playback and watching for media…");
    if (selected) await mode("probe");
    if (revision !== viewRevision) return;
    const result = await requestPlayback(targetTab, selected);
    if (revision !== viewRevision) return;
    if (result !== "playing" && result !== "requested") {
      notify("Press Play on the page, then select Scan page. This player needs a manual click.");
      return;
    }
    await scan(selected);
    if (revision === viewRevision) notify("Rescanned after requesting playback. If the player is still loading, scan again once it starts.");
  } catch (error) { if (revision === viewRevision) notify(error.message); }
  finally { if (revision === viewRevision) $("play").disabled = $("rescan").disabled = false; }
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
  if (!change) return;
  inspectorState = change.newValue || {};
  if (change.oldValue?.imageMode !== inspectorState.imageMode || change.oldValue?.picker?.token !== inspectorState.picker?.token) {
    showInspectorState();
  }
  if (inspectorState.page && inspectorState.page !== tab.url && inspectorState.page !== change.oldValue?.page) {
    chrome.tabs.get(tab.id).then(current => { tab = current; return showView(view, false, false); }).catch(e => notify(e.message));
    return;
  }
  if (view !== "videos") return;
  if (change.oldValue?.selected?.playerId !== inspectorState.selected?.playerId ||
      change.oldValue?.selected?.documentId !== inspectorState.selected?.documentId) {
    showView("videos", false, false).catch(e => notify(e.message));
    return;
  }
  pageState.watch = inspectorState.watch;
  if (change.oldValue?.watch?.found?.length !== pageState.watch?.found?.length) showVideoTools();
  if (change.oldValue?.lookup?.id === inspectorState.lookup?.id &&
      change.oldValue?.lookup?.status === inspectorState.lookup?.status) return;
  pageState.lookup = inspectorState.lookup;
  showLookup();
  if (!idle || pageState.lookup?.status === "done") {
    if (idle) $("media-heading").textContent = "Video download options";
    idle = false;
    render();
  }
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
      multiplePlayers: selected && (scopedResults || browserItems.some(i => i.documentId === selected.documentId && i.playerId && i.playerId !== selected.playerId)),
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
window.addEventListener("pagehide", () => { scanning?.abort(); resetImageScan(); });
if (detached) {
  document.body.classList.add("detached");
  chrome.tabs.onRemoved.addListener(id => { if (id === sourceTabId) window.close(); });
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (id === sourceTabId && (change.url || change.status === "loading")) window.close();
  });
}
function showInspectorState() {
  const images = view === "images";
  const active = images ? !!inspectorState.imageMode : !!inspectorState.picker;
  $("stop-inspector").hidden = !active;
  if (idle) {
    const noun = images ? "an image" : "a video";
    $(images ? "image-status" : "status").textContent = active
      ? "Click " + noun + " on the page. Press Esc to finish."
      : "Choose Select element to inspect " + noun + ", or Scan page to list all sources.";
  }
}
function showVideoTools() {
  $("clear").hidden = $("selection").hidden = !pageState.selected;
  $("selection").textContent = pageState.selected ? "Picked player · " + pageState.selected.title : "";
  $("play").textContent = pageState.selected ? "Play & scan this player" : "Play & scan";
  $("watch").textContent = pageState.watch ? "Stop watching (" + pageState.watch.found.length + " found)" : "Watch while I press Play";
}
async function showView(next, persist = true, arm = true) {
  const revision = ++viewRevision;
  scanning?.abort();
  resetImageScan();
  view = next;
  const images = next === "images";
  const status = $(images ? "image-status" : "status");
  idle = false;
  scopedResults = false;
  browserItems = [];
  hashes = new Map();
  $("results").replaceChildren();
  $("image-results").replaceChildren();
  $("image-settings").hidden = $("image-notice").hidden = $("notice").hidden = true;
  $("cookie-retry").hidden = $("open-embed").hidden = $("setup").hidden = true;
  $("select-element").disabled = $("rescan").disabled = true;
  $("media-heading").textContent = images ? "Select an image" : "Select a video";
  $("images-view").setAttribute("aria-pressed", String(images));
  $("videos-view").setAttribute("aria-pressed", String(!images));
  $("video-panel").hidden = $("video-footer").hidden = images;
  $("image-panel").hidden = !images;
  $("tools").hidden = $("extractor").hidden = $("play").hidden = true;
  $("play").disabled = false;
  status.textContent = "";
  try {
    if (persist) await mode("setView", { view: next });
    if (revision !== viewRevision) return;
    const local = tab?.url?.startsWith("file:");
    if (local && images) {
      if (!await chrome.extension.isAllowedFileSchemeAccess()) throw new Error("Enable Allow access to file URLs in FrameHarbor’s extension details to inspect this file.");
    } else if (!/^https?:/.test(tab?.url || "")) {
      throw new Error(local ? "Choose Images to inspect local files." : "Open a website to select media or scan a page.");
    }
    if (revision !== viewRevision) return;
    pageState = { ...inspectorState };
    $("tools").hidden = $("extractor").hidden = $("play").hidden = images;
    const resumeVideo = !images && !persist && !pageState.picker;
    if (!images) {
      showVideoTools();
      showLookup();
      if (resumeVideo && pageState.selected) { await scan(pageState.selected); return; }
      if (resumeVideo && pageState.lookup) {
        $("media-heading").textContent = "Video download options";
        await mode("syncLookup");
        if (revision !== viewRevision) return;
        if (pageState.lookup?.status === "done") render();
      }
    }
    idle = !resumeVideo || !pageState.lookup;
    if (arm && !detached && idle && (images || (!pageState.watch && !pageState.picker))) {
      await setInspector(true, next);
    }
    if (revision !== viewRevision) return;
    showInspectorState();
    $("select-element").disabled = $("rescan").disabled = false;
  } catch (error) {
    if (revision === viewRevision) {
      idle = false;
      status.textContent = error.message;
      showInspectorState();
      // Full-page scanning is still available if this particular inspector failed to start.
      if (/^https?:/.test(tab?.url || "")) $("select-element").disabled = $("rescan").disabled = false;
    }
  }
}
$("videos-view").onclick = () => { if (view !== "videos") showView("videos"); };
$("images-view").onclick = () => { if (view !== "images") showView("images"); };
async function openPopup() {
  tab = detached ? await chrome.tabs.get(sourceTabId) :
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const key = "tab:" + tab?.id;
  const [session, prefs] = await Promise.all([chrome.storage.session.get(key), chrome.storage.local.get(["mediaView", "trackPreferences"])]);
  preferences = prefs.trackPreferences || {};
  const state = session[key];
  $("site").textContent = tab?.url ? new URL(tab.url).hostname || (tab.url.startsWith("file:") ? "Local file" : "") : "";
  inspectorState = state || {};
  $("videos-view").disabled = $("images-view").disabled = false;
  const activeView = state?.imageMode ? "images" : state?.picker ? "videos" : null;
  await showView(activeView || prefs.mediaView || state?.view || (tab?.url?.startsWith("file:") ? "images" : "videos"), false);
}
openPopup().catch(error => notify(error.message));
