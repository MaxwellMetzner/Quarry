import { responseBytes } from "./media-headers.js";

const extensions = new Set(["mp4", "m4v", "webm", "mov", "ogv", "mkv", "avi", "flv", "mpeg", "mpg", "3gp"]);
const containers = {
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv",
  "video/x-matroska": "mkv", "video/x-msvideo": "avi", "video/mpeg": "mpeg", "video/3gpp": "3gp",
};

export function mediaType(raw, contentType = "", fromPlayer = false) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol === "blob:") return fromPlayer ? "blob" : null;
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  const mime = (contentType || url.searchParams.get("mime") || "").split(";")[0].trim().toLowerCase();
  const path = url.pathname.toLowerCase();
  const ext = path.split(".").pop();
  if (mime.includes("mpegurl") || ext === "m3u8") return "hls";
  if (mime === "application/dash+xml" || ext === "mpd") return "dash";
  if (mime.startsWith("audio/") || /^(audio|text)\//.test(url.searchParams.get("mime") || "")) return null;
  if (/\.(m4s|cmfv|cmfa|ts|m4a|aac|vtt)$/.test(path) || mime === "video/mp2t" ||
      /(?:^|\/)(?:init(?:ialization)?(?:[_-][^/]*)?|(?:seg(?:ment)?|chunk|frag(?:ment)?)[_-]?\d+[^/]*)\.mp4$/.test(path) ||
      url.searchParams.has("range") || url.searchParams.has("sq")) return null;
  if (mime.startsWith("video/") || extensions.has(ext) || fromPlayer) return "file";
  return null;
}

export function fileExtension(item) {
  const mime = (item.mime || "").split(";")[0].toLowerCase();
  const ext = new URL(item.url).pathname.split(".").pop().toLowerCase();
  return extensions.has(ext) ? ext : containers[mime] || (mime === "video/x-flv" ? "flv" : "");
}

export function safeName(title) {
  let name = String(title || "Video").normalize("NFC").replace(/[\x00-\x1f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 100).replace(/^[. ]+|[. ]+$/g, "");
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = "_" + name;
  return name || "Video";
}

export function videoFilename(item, title) {
  const name = safeName(title), ext = fileExtension(item);
  return ext && !name.toLowerCase().endsWith("." + ext) ? name + "." + ext : name;
}

export function formatBytes(n) {
  if (!(n > 0)) return "";
  if (n < 1024) return Math.round(n) + " B";
  if (n < 1024 ** 2) return Math.round(n / 1024) + " KB";
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + " MB";
  return (n / 1024 ** 3).toFixed(2) + " GB";
}

export function formatDuration(seconds) {
  if (!(seconds > 0) || !Number.isFinite(seconds)) return "";
  const total = Math.round(seconds), hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  return (hours ? hours + ":" + String(minutes).padStart(2, "0") : minutes) + ":" + String(total % 60).padStart(2, "0");
}

export function sourcePage(raw, title = "") {
  try {
    const url = new URL(raw);
    if (!["http:", "https:", "file:"].includes(url.protocol) || url.username || url.password) return null;
    return { url: url.href, title: String(title || url.hostname || "Local file").slice(0, 200) };
  } catch { return null; }
}

export function sourceLink(job) {
  const page = sourcePage(job.page?.url || (job.kind === "site" && job.url), job.page?.title || job.title);
  if (!page) return null;
  const link = document.createElement("a");
  link.className = "origin";
  link.href = page.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = page.title + "\n" + page.url;
  link.textContent = "Open source page · " + (new URL(page.url).hostname || "Local file");
  return link;
}

export function structuredDuration(value) {
  if (typeof value !== "string") return 0;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(value || "");
  return m ? Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0) : 0;
}

function structuredSize(value) {
  if (!["number", "string"].includes(typeof value)) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*(bytes?|[kmgt]i?b|b)?$/i.exec(value || "");
  if (!m) return 0;
  const unit = (m[2] || "b").toLowerCase();
  return Number(m[1]) * (unit.includes("i") ? 1024 : 1000) ** Math.max(0, "bkmgt".indexOf(unit[0]));
}

export function responseCandidate(details) {
  if (details.method !== "GET" || ![200, 206].includes(details.statusCode) || !details.documentId) return null;
  const headers = Object.fromEntries((details.responseHeaders || []).map(h => [h.name.toLowerCase(), h.value]));
  const mime = headers["content-type"] || "";
  const kind = mediaType(details.url, mime);
  if (!kind) return null;
  const size = kind === "file" ? responseBytes(details.statusCode, headers["content-length"], headers["content-range"]) : 0;
  return { url: details.url, mime, kind, size, source: "Network" };
}

const evidence = { Player: 5, "Player config": 4, Metadata: 4, Network: 3, Resource: 2, Link: 1 };

function score(x, preferredLanguage) {
  const preview = /(?:^|[\s/_.-])(preview|teaser|advert|preroll|thumbnail)(?:$|[\s/_.-])/i.test(
    new URL(x.url).pathname + " " + (x.title || ""));
  return [({ selected: 3, likely: 2, possible: 1 })[x.match] || 0,
    Number(x.kind !== "stream" && !x.problem && !x.checking),
    Number(!preview), Number(!!x.playing), Number(x.area >= 320 * 180 || x.source === "Metadata"),
    x.height || 0, Number(!!preferredLanguage && (x.track?.language || x.language) === preferredLanguage),
    x.size || 0, x.area || 0, evidence[x.source] || 0];
}
export function compareCandidates(a, b, preferredLanguage) {
  const left = score(a, preferredLanguage), right = score(b, preferredLanguage);
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return right[i] - left[i];
  return a.url.localeCompare(b.url);
}
export function recommendationReason(best, other, preferredLanguage) {
  if (best.match === "selected") return best.kind === "native" ? "yt-dlp matched the player you picked" : "Declared by the player you picked";
  if (best.match === "likely") return "Likely stream for the player you picked";
  if (best.likelyPlayer) return "Likely stream for the visible player";
  if (!other) return "Only available source";
  const a = score(best, preferredLanguage), b = score(other, preferredLanguage);
  const reason = ["", "Available to download", "Other source appears to be a preview", "Currently playing",
    best.source === "Metadata" ? "Featured in page metadata" : "Visible on the page",
    "Higher reported resolution", "Preferred audio language",
    best.estimated || other.estimated ? "Larger estimated file" : "Larger reported file",
    "Larger visible player", "Stronger source evidence"];
  return reason[a.findIndex((n, i) => n !== b[i])] || "Equally ranked sources";
}

export function rankedCandidates(rows) {
  const merged = new Map(), owners = new Map();
  const sourceKey = row => JSON.stringify([row.documentId, row.kind === "native", row.url.split("#")[0]]);
  for (const row of rows.filter(r => r.playerId)) {
    const key = sourceKey(row);
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(row.playerId);
  }
  for (const row of rows) {
    const kind = row.kind || mediaType(row.url, row.mime, row.source === "Player" || row.trustedVideo);
    if (!kind) continue;
    const source = sourceKey(row);
    for (const playerId of row.playerId ? [row.playerId] : owners.get(source) || [null]) {
      const key = JSON.stringify([source, playerId]);
      const prev = merged.get(key) || {};
      const mediaSize = ["file", "blob", "native"].includes(kind) || row.estimated || row.mediaBytes
        ? row.size || structuredSize(row.contentSize) : 0;
      const primary = (evidence[prev.source] || 0) > (evidence[row.source] || 0) ? prev : row;
      merged.set(key, {
        ...prev, ...primary, playerId, observedAt: Math.max(prev.observedAt || 0, row.observedAt || 0),
        url: row.url, kind: prev.kind === "file" ? kind : prev.kind || kind,
        mime: row.mime || prev.mime, title: primary.title || prev.title || row.title,
        width: Math.max(prev.width || 0, row.width || 0), height: Math.max(prev.height || 0, row.height || 0),
        size: Math.max(prev.size || 0, mediaSize), duration: Math.max(prev.duration || 0, row.duration || structuredDuration(row.isoDuration)),
        playing: Boolean(prev.playing || row.playing), area: Math.max(prev.area || 0, row.area || 0),
        observed: Boolean(prev.observed || row.observed || ["Network", "Resource"].includes(row.source)),
      });
    }
  }
  return [...merged.values()].sort(compareCandidates);
}

export function associateStreams(rows, selected, probe, wholePage = true) {
  const items = rows.map(item => ({ ...item }));
  const selectedFrame = item => selected && item.documentId === selected.documentId;
  const recent = item => selectedFrame(item) && probe?.playerId === selected.playerId &&
    probe.documentId === selected.documentId && item.observedAt >= probe.start && item.observedAt <= probe.end;
  const possible = items.filter(item => selectedFrame(item) && !item.playerId && item.observed &&
    (["hls", "dash"].includes(item.kind) || recent(item)));
  for (const item of items) {
    if (selectedFrame(item) && item.playerId === selected.playerId) item.match = "selected";
    else if (possible.includes(item)) item.match = "possible";
  }
  // Inferring a blob-to-manifest match requires knowing which other players share the frame.
  if (!wholePage) return items;
  const hidden = new Set();
  for (const player of items.filter(i => i.kind === "stream" && i.url.startsWith("blob:"))) {
    const peers = items.filter(i => i.documentId === player.documentId);
    const manifests = peers.filter(i => i.observed && ["hls", "dash"].includes(i.kind));
    if (peers.some(i => i !== player && i.source === "Player") || manifests.length !== 1) continue;
    const stream = manifests[0];
    if (stream.source === "Player") continue;
    stream.title ||= player.title;
    stream.area = player.area;
    stream.playing = player.playing;
    stream.height ||= player.height;
    stream.duration ||= player.duration;
    if (!stream.size && stream.bitrate && stream.duration) {
      stream.size = stream.bitrate * stream.duration / 8;
      stream.estimated = true;
    }
    stream.likelyPlayer = true;
    if (player.match === "selected") stream.match = "likely";
    hidden.add(player);
  }
  const triggered = possible.filter(recent);
  if (triggered.length === 1 && !items.some(i => i.match === "selected" && i.kind !== "stream") &&
      !items.some(i => selectedFrame(i) && i.playing && i.playerId && i.playerId !== selected.playerId)) {
    triggered[0].match = "likely";
  }
  return items.filter(i => !hidden.has(i)).sort(compareCandidates);
}

// A player declaration or master playlist supplies the relationship between quality choices.
export function groupCandidates(items) {
  const groups = new Map();
  for (const item of items) {
    const key = JSON.stringify(item.playerId ? [item.documentId, "player", item.playerId] :
      [item.documentId, item.kind, item.url]);
    if (!groups.has(key)) groups.set(key, { key, options: [] });
    const options = groups.get(key).options;
    if (!item.variants?.length) { options.push(item); continue; }
    for (const [index, v] of item.variants.entries()) {
      const size = index === 0 ? item.size : item.duration * v.bitrate / 8;
      options.push({ ...item, height: v.height, bitrate: v.bitrate, variantUrl: v.url, size,
        estimated: index === 0 ? item.estimated : !!size, problem: index === 0 ? item.problem : "",
        separate: v.separate, audioUrls: v.audioUrls || [] });
    }
  }
  const merged = mergeRenditions([...groups.values()]);
  for (const group of merged) {
    const playing = group.options.some(o => o.playing);
    const likelyPlayer = group.options.some(o => o.likelyPlayer);
    const area = Math.max(0, ...group.options.map(o => o.area || 0));
    const match = group.options.map(o => o.match).sort((a, b) => (matchRank[b] || 0) - (matchRank[a] || 0))[0];
    const variantUrls = new Set(group.options.map(o => o.variantUrl).filter(Boolean));
    const seen = new Map();
    group.options = group.options.filter(o => o.variantUrl || !variantUrls.has(o.url))
      .map(o => ({ ...o, playing, likelyPlayer, match, area })).sort(compareCandidates)
      .filter(o => {
        // Sites often list the same rendition under several signed playlist URLs.
        if (!o.height || !["hls", "dash"].includes(o.kind)) return true;
        const key = JSON.stringify([o.kind, o.height, !!o.separate]);
        if (seen.has(key) && seen.get(key) !== o.url) return false;
        seen.set(key, o.url);
        return true;
      });
  }
  return merged.sort((a, b) => compareCandidates(a.options[0], b.options[0]));
}

const matchRank = { selected: 3, likely: 2, possible: 1 };

// Strip quality markers so 1080P_4000K_123.mp4 and 720P_2000K_123.mp4 compare equal.
function renditionPath(raw) {
  const url = new URL(raw);
  return url.hostname + url.pathname.toLowerCase().replace(/\d{3,4}p|\d+k(?:bps)?|\d{3,4}x\d{3,4}/g, "#");
}

// Same host and path, except for segments that each name a quality such as /720/ or /hd_1080/.
const qualitySegment = /(?:^|\D)(?:144|240|360|480|540|576|720|1080|1440|2160)(?:p|\D|$)|\d+k(?:bps)?(?:\D|$)/;
function qualityVariantPaths(a, b) {
  const x = new URL(a), y = new URL(b);
  if (x.hostname !== y.hostname) return false;
  const p = x.pathname.toLowerCase().split("/"), q = y.pathname.toLowerCase().split("/");
  return p.length === q.length && p.some((s, i) => s !== q[i]) &&
    p.every((s, i) => s === q[i] || (qualitySegment.test(s) && qualitySegment.test(q[i])));
}

// Player configs often declare one playlist per quality instead of a master playlist.
function mergeRenditions(groups) {
  const streams = g => g.options.length && g.options.every(o => ["hls", "dash"].includes(o.kind));
  const sameVideo = (a, b) => {
    const x = a.options[0], y = b.options[0];
    if (x.documentId !== y.documentId) return false;
    if (x.playerId && y.playerId && x.playerId !== y.playerId) return false;
    if (renditionPath(x.url) === renditionPath(y.url)) return true;
    // A matching title and running time alone can't tell two uploads apart; the URLs must also differ only by quality.
    return x.duration > 0 && Math.abs(x.duration - y.duration) <= 1 && !!x.title && x.title === y.title &&
      qualityVariantPaths(x.url, y.url);
  };
  const result = [];
  for (const group of groups) {
    const target = streams(group) && result.find(other => streams(other) && sameVideo(other, group));
    if (!target) { result.push(group); continue; }
    target.options.push(...group.options);
    if (group.options[0].playerId && !target.options[0].playerId) target.key = group.key;
  }
  return result;
}
