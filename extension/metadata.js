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
  if (mpd.localName !== "MPD") return false;
  const periods = [...mpd.querySelectorAll("Period")];
  const formats = [...mpd.querySelectorAll("Period AdaptationSet > Representation")].map(rep => {
    const attr = key => rep.getAttribute(key) || rep.parentElement.getAttribute(key) || "";
    return { type: attr("contentType") || attr("mimeType").split("/")[0], h: Number(attr("height")), rate: Number(rep.getAttribute("bandwidth")) };
  });
  const video = formats.filter(f => f.type === "video" || f.h).sort((a, b) => b.h - a.h || b.rate - a.rate)[0];
  if (!video) return false;
  item.height ||= video.h;
  const lengths = periods.map(p => structuredDuration(p.getAttribute("duration")));
  item.duration ||= structuredDuration(mpd.getAttribute("mediaPresentationDuration")) ||
    (lengths.every(Boolean) && lengths.reduce((sum, n) => sum + n, 0));
  const audio = formats.filter(f => f.type === "audio").sort((a, b) => b.rate - a.rate)[0];
  if (periods.length === 1 && video.rate && item.duration && (!audio || audio.rate)) {
    item.estimated = true;
    item.size = (video.rate + (audio?.rate || 0)) * item.duration / 8;
  }
  return true;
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

export async function enrichCandidates(items, tabId, signal) {
  const children = new Set(), playlists = new Map();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  function playlist(url) {
    if (!playlists.has(url)) playlists.set(url, readPlaylist(url, AbortSignal.any([deadline, AbortSignal.timeout(3500)])));
    return playlists.get(url);
  }
  const files = items.filter(i => ["file", "blob"].includes(i.kind)).slice(0, 24);
  const queue = items.filter(i => ["hls", "dash"].includes(i.kind)).slice(0, 6).concat(files);
  async function work() {
    while (queue.length && !deadline.aborted) {
      const item = queue.shift();
      try {
        const timeout = AbortSignal.any([deadline, AbortSignal.timeout(3500)]);
        if (["file", "blob"].includes(item.kind)) {
          const result = item.kind === "file" ? await checkMedia(item.url, "video", 3500, deadline) :
            (await chrome.scripting.executeScript({ target: { tabId, documentIds: [item.documentId] },
              func: checkMedia, args: [item.url, "video", 3500] }))[0]?.result;
          if (!result || result.error) continue;
          item.verified = true;
          item.extension = result.extension;
          await Promise.allSettled([
            !item.size && contentLength(item.url, timeout).then(n => { if (n) item.size = n; }),
            item.kind === "file" && !item.duration && playerMetadata(item, timeout)
          ]);
          continue;
        }
        if (item.kind === "dash") { item.verified = await inspectDash(item, timeout); continue; }
        let plan = await playlist(item.url);
        if (plan.variants) {
          for (const url of plan.renditions) {
            children.add(JSON.stringify([item.documentId, url]));
          }
          const verified = [];
          for (const variant of plan.variants) {
            if (deadline.aborted) break;
            try {
              const media = await playlist(variant.url);
              if (!media.parts) continue;
              verified.push({ variant, media });
              children.add(JSON.stringify([item.documentId, variant.url]));
            } catch { /* Leave unplayable qualities out of the menu. */ }
          }
          if (!verified.length) continue;
          item.variants = verified.map(entry => entry.variant);
          plan = verified[0].media;
        }
        const top = item.variants?.[0];
        if (top) {
          item.height = top.height || item.height;
          item.bitrate = top.bitrate;
        }
        item.verified = true;
        item.duration = plan.duration || item.duration;
        if (!top?.separate && plan.parts?.every(p => p.range)) {
          item.size = plan.parts.reduce((sum, p) => sum + p.range.end - p.range.start + 1, 0);
          item.mediaBytes = true;
        } else if (item.bitrate && item.duration) {
          item.size = item.bitrate * item.duration / 8;
          item.estimated = true;
        } else if (plan.parts && !top?.separate) {
          // A server may decline HEAD even when the playlist itself is downloadable.
          await estimatePlaylist(item, plan, deadline).catch(() => {});
        }
      } catch { /* Unverified candidates stay out of the results. */ }
    }
  }
  await Promise.all([work(), work(), work(), work()]);
  return items.filter(item => (item.verified || item.kind === "stream") &&
    (item.playerId || !children.has(JSON.stringify([item.documentId, item.url]))));
}
