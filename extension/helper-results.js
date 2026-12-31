import { compareCandidates, formatBytes, formatDuration } from "./catalog.js";

export function helperSetupError(message) {
  return /native messaging host|native host|specified native|could not establish connection|unrecognized.*request|update the (?:VidEO|Quarry) helper/i.test(message);
}

export function preferredCaption(video, preferences) {
  const available = (video?.captions || []).filter(c => c.language === preferences.caption);
  return available.find(c => !!c.automatic === !!preferences.captionAutomatic) || available[0];
}

export async function indexSources(items, hashes) {
  const urls = new Set(items.flatMap(i => [i.url, ...(i.variants || []).map(v => v.url)]));
  await Promise.all([...urls].filter(url => !hashes.has(url)).map(async url => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
    hashes.set(url, [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, "0")).join(""));
  }));
}

export function addHelperFormats(groups, lookup, hashes, preferences) {
  if (lookup?.status !== "done") return;
  const { video, selected } = lookup;
  const urls = new Set(video.sourceHashes);
  const matches = groups.filter(g => g.options.some(o => o.url === video.directUrl ||
    (lookup.scope === "media" && o.url === lookup.url) || urls.has(hashes.get(o.url)) ||
    urls.has(hashes.get(o.variantUrl))));
  const picked = matches.filter(g => g.options.some(o => o.match === "selected"));
  const players = matches.filter(g => g.options.some(o => o.playerId));
  const sameDocument = new Set(matches.map(g => g.options[0].documentId)).size === 1;
  const canCombine = sameDocument && players.length <= 1;
  const matching = picked.length === 1 ? picked[0] : canCombine ? players[0] || matches[0] : null;
  const group = matching || { key: JSON.stringify(["helper", lookup.url, video.videoId]), options: [] };
  const browser = matching?.options[0];
  if (!matching) {
    groups.push(group);
  } else {
    if (canCombine) {
      for (const other of matches) {
        if (other === matching) continue;
        group.options.push(...other.options);
        groups.splice(groups.indexOf(other), 1);
      }
    }
    for (const option of group.options) {
      option.duration ||= video.duration;
      if (option.kind === "file" && option.url === video.directUrl) {
        option.height ||= video.height;
        if (!option.size) { option.size = video.size; option.estimated = video.estimated; }
      }
    }
  }
  const targeted = !matches.length && selected && lookup.scope === "embed" && !groups.some(g => g.options.some(o =>
    o.documentId === selected.documentId && o.playerId && o.playerId !== selected.playerId));
  const audio = video.audio || [];
  const formats = video.formats?.length ? video.formats : [video];
  for (const f of formats) {
    const track = f.videoOnly && (audio.find(a => a.language && a.language === preferences.audio) ||
      audio.find(a => a.formatId === video.defaultAudio) || audio[0]);
    const size = track ? (f.size && track.size ? f.size + track.size : 0) : f.size;
    group.options.push({ ...f, kind: "native", source: "yt-dlp", url: lookup.url, title: video.title,
      duration: video.duration, videoId: video.videoId, videoFormatId: f.formatId,
      formatId: track ? f.formatId + "+" + track.formatId : f.formatId,
      track, size, estimated: !!(f.estimated || track), playing: browser?.playing, area: browser?.area,
      match: browser?.match || (targeted ? "likely" : undefined) });
  }
  group.options.sort((a, b) => compareCandidates(a, b, preferences.audio));
}

export function nativeProgress(m) {
  const stage = { extracting: "Finding formats", video: "Downloading video", audio: "Downloading audio",
    merging: "Merging video and audio", processing: "Finishing the file", delivering: "Saving to Chrome Downloads" }[m.stage];
  if (!stage) return m.message || "";
  return [stage, m.bytes > 0 && (formatBytes(m.bytes) + (m.total > 0 ? " of " + formatBytes(m.total) : "")),
    m.speed > 0 && formatBytes(m.speed) + "/s", Number.isFinite(m.eta) && m.eta > 0 && formatDuration(m.eta) + " left on this track"]
    .filter(Boolean).join(" · ");
}
