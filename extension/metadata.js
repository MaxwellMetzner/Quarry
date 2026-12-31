import { structuredDuration } from "./catalog.js";
import { checkMedia, fetchMediaHeaders } from "./media-headers.js";
import { readManifestText, readPlaylist } from "./hls.js";

async function contentLength(url, signal) {
  const info = await fetchMediaHeaders(url, signal);
  if (info && !/^(?:text\/|application\/(?:json|xml))/i.test(info.contentType)) return info.contentLength;
}

async function estimatePlaylist(item, plan, signal) {
  const media = plan.parts.filter(p => p.duration);
  if (!media.length) return;
  const sample = [...new Set([media[0], media[Math.floor(media.length / 2)], media.at(-1)])];
  const init = plan.ext === "mp4" ? plan.parts[0] : null;
  const parts = init ? [init, ...sample] : sample;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
  const sizes = await Promise.all(parts.map(p => p.range ? p.range.end - p.range.start + 1 : contentLength(p.url, timeout)));
  if (!sizes.every(n => n > 0)) return;
  const overhead = init ? sizes.shift() : 0;
  item.estimated = sample.length !== media.length;
  item.mediaBytes = true;
  item.size = overhead + sizes.reduce((a, b) => a + b, 0) * plan.duration / sample.reduce((sum, p) => sum + p.duration, 0);
}

async function inspectDash(item, signal) {
  const { text } = await readManifestText(item.url, signal);
  const mpd = new DOMParser().parseFromString(text, "application/xml").documentElement;
  if (mpd.localName !== "MPD" || mpd.getAttribute("type") === "dynamic") return;
  const periods = [...mpd.querySelectorAll("Period")];
  const lengths = periods.map(p => structuredDuration(p.getAttribute("duration")));
  item.duration ||= structuredDuration(mpd.getAttribute("mediaPresentationDuration")) ||
    (lengths.every(Boolean) && lengths.reduce((sum, n) => sum + n, 0));
  if (periods.length !== 1) return;
  const formats = [...periods[0].querySelectorAll("AdaptationSet > Representation")].map(rep => {
    const attr = key => rep.getAttribute(key) || rep.parentElement.getAttribute(key) || "";
    return { type: attr("contentType") || attr("mimeType").split("/")[0], h: Number(attr("height")), rate: Number(rep.getAttribute("bandwidth")) };
  });
  const video = formats.filter(f => f.type === "video" || f.h).sort((a, b) => b.h - a.h || b.rate - a.rate)[0];
  if (!video) return;
  item.height ||= video.h;
  const audio = formats.filter(f => f.type === "audio").sort((a, b) => b.rate - a.rate)[0];
  if (video.rate && item.duration && (!audio || audio.rate)) {
    item.estimated = true;
    item.size = (video.rate + (audio?.rate || 0)) * item.duration / 8;
  }
}

function playerMetadata(item, signal) {
  return new Promise(resolve => {
    const player = document.createElement("video");
    function finish() {
      if (Number.isFinite(player.duration) && player.duration > 0) item.duration = player.duration;
      item.height ||= player.videoHeight;
      player.onloadedmetadata = player.onerror = null;
      signal.removeEventListener("abort", finish);
      player.removeAttribute("src");
      player.load();
      resolve();
    }
    if (signal.aborted) { resolve(); return; }
    player.preload = "metadata";
    player.onloadedmetadata = player.onerror = finish;
    signal.addEventListener("abort", finish, { once: true });
    player.src = item.url;
  });
}

// Bound the number of simultaneous CDN requests. Rows are usable before enrichment.
export async function enrichCandidates(items, signal) {
  const children = new Set(), playlists = new Map();
  function playlist(url) {
    if (!playlists.has(url)) playlists.set(url, readPlaylist(url, signal));
    return playlists.get(url);
  }
  const files = items.filter(i => i.kind === "file").slice(0, 24);
  for (const item of items.filter(i => i.kind === "file")) item.checking = true;
  const queue = items.filter(i => ["hls", "dash"].includes(i.kind)).slice(0, 6).concat(files);
  async function work() {
    while (queue.length && !signal.aborted) {
      const item = queue.shift();
      if (item.kind === "file") {
        const result = await checkMedia(item.url, "video");
        item.checking = false;
        if (result.error) {
          item.problem = result.error;
          continue;
        }
        item.verified = true;
        item.extension = result.extension;
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
        await Promise.allSettled([
          !item.size && contentLength(item.url, timeout).then(n => { if (n) item.size = n; }),
          !item.duration && playerMetadata(item, timeout)
        ]);
        continue;
      }
      try {
        if (item.kind === "dash") { await inspectDash(item, signal); continue; }
        let plan = await playlist(item.url);
        const top = plan.variants?.[0];
        if (top) {
          item.variants = plan.variants;
          for (const url of [...plan.variants.map(v => v.url), ...plan.renditions]) {
            children.add(JSON.stringify([item.documentId, url]));
          }
          item.height = top.height || item.height;
          item.bitrate = top.bitrate;
          plan = await playlist(top.url);
        }
        item.duration = plan.duration || item.duration;
        if (!top?.separate && plan.parts?.every(p => p.range)) {
          item.size = plan.parts.reduce((sum, p) => sum + p.range.end - p.range.start + 1, 0);
          item.mediaBytes = true;
        } else if (item.bitrate && item.duration) {
          item.size = item.bitrate * item.duration / 8;
          item.estimated = true;
        } else if (plan.parts && !top?.separate) {
          // A server may decline HEAD even when the playlist itself is downloadable.
          await estimatePlaylist(item, plan, signal).catch(() => {});
        }
      } catch (error) { item.problem = error.message; }
    }
  }
  await Promise.all([work(), work(), work(), work()]);
  for (const item of items.filter(i => i.kind === "file" && i.checking)) {
    item.checking = false;
    item.problem = "This source was not verified. Use yt-dlp or select the source from the player.";
  }
  return items.filter(item => !(item.kind === "file" && item.problem) &&
    (item.playerId || !children.has(JSON.stringify([item.documentId, item.url]))));
}
