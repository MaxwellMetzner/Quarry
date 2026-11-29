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
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return { url: url.href, title: String(title || url.hostname).slice(0, 200) };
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
  link.textContent = "Open source page · " + new URL(page.url).hostname;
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
  const total = details.statusCode === 206 ? (headers["content-range"] || "").match(/\/(\d+)$/)?.[1] : headers["content-length"];
  return { url: details.url, mime, kind, size: kind === "file" ? Number(total) || 0 : 0, source: "Network" };
}

const evidence = { Player: 5, Metadata: 4, Network: 3, Resource: 2, Link: 1 };

export function rankedCandidates(rows) {
  const merged = new Map();
  for (const row of rows) {
    const kind = row.kind || mediaType(row.url, row.mime, row.source === "Player" || row.trustedVideo);
    if (!kind) continue;
    const key = (kind === "native" ? "native " : "") + row.url.split("#")[0];
    const prev = merged.get(key) || {};
    const mediaSize = ["file", "blob", "native"].includes(kind) || row.estimated || row.mediaBytes
      ? row.size || structuredSize(row.contentSize) : 0;
    const primary = (evidence[prev.source] || 0) > (evidence[row.source] || 0) ? prev : row;
    merged.set(key, {
      ...prev, ...primary, url: row.url, kind: prev.kind === "file" ? kind : prev.kind || kind,
      mime: row.mime || prev.mime, title: primary.title || prev.title || row.title,
      width: Math.max(prev.width || 0, row.width || 0), height: Math.max(prev.height || 0, row.height || 0),
      size: Math.max(prev.size || 0, mediaSize), duration: Math.max(prev.duration || 0, row.duration || structuredDuration(row.isoDuration)),
      playing: Boolean(prev.playing || row.playing), area: Math.max(prev.area || 0, row.area || 0),
      observed: Boolean(prev.observed || row.observed || ["Network", "Resource"].includes(row.source)),
    });
  }
  function score(x) {
    const preview = /(?:^|[\s/_.-])(preview|teaser|advert|preroll|thumbnail)(?:$|[\s/_.-])/i.test(
      new URL(x.url).pathname + " " + (x.title || ""));
    return [Number(x.kind !== "stream"), Number(!preview), Number(x.playing),
      Number(x.area >= 320 * 180 || x.source === "Metadata"), x.height, x.size, x.area, evidence[x.source] || 0];
  }
  return [...merged.values()].map(item => ({ item, score: score(item) })).sort((a, b) => {
    for (let i = 0; i < a.score.length; i++) if (a.score[i] !== b.score[i]) return b.score[i] - a.score[i];
    return a.item.url.localeCompare(b.item.url);
  }).map(({ item }) => item);
}

export function associateStreams(items) {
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
    hidden.add(player);
  }
  return items.filter(i => !hidden.has(i));
}
