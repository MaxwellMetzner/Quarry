// Chrome serializes this function into each frame's isolated world.
export async function scanFrame(since, probeBlobs = true, playerId = null) {
  const rows = [];
  const blobs = new Map();
  const baseTitle = document.title.slice(0, 160);
  function add(raw, source, extra = {}) {
    if (typeof raw !== "string" || !raw.trim() || raw.length > 8192) return;
    let url;
    try { url = new URL(raw, document.baseURI); } catch { return; }
    if (!["https:", "http:", "blob:"].includes(url.protocol)) return;
    rows.push({ url: url.href, source, ...extra });
  }
  function addVideo(video) {
    const rect = video.getBoundingClientRect();
    const visibleWidth = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left));
    const visibleHeight = Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
    const fields = { playerId: playerId || vidEoPlayers.id(video), title: video.getAttribute("aria-label") || video.title || baseTitle,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      area: visibleWidth * visibleHeight, playing: !video.paused && !video.ended };
    for (const row of vidEoPlayers.sources(video)) add(row.url, "Player", { ...fields, ...row, playing: fields.playing && row.current });
    if (!video.currentSrc && !video.src && video.srcObject) rows.push({ kind: "stream", url: location.href, source: "Player", ...fields });
  }
  if (playerId) {
    const player = vidEoPlayers.pickedPlayer(playerId);
    if (!player) return { missing: true, rows: [], url: location.href };
    const video = player.matches("video") ? player : player.querySelector("video");
    if (video) addVideo(video);
  } else {
    collectPage();
  }
  function collectPage() {
    for (const root of vidEoPlayers.roots()) {
      for (const video of root.querySelectorAll("video")) addVideo(video);
      for (const link of root.querySelectorAll("a[href]")) {
        if (/\.(?:mp4|m4v|webm|mov|ogv|mkv|avi|flv|mpeg|mpg|3gp|m3u8|mpd)(?:[?#]|$)/i.test(link.pathname)) {
          add(link.href, "Link", { title: link.textContent.trim().slice(0, 160) });
        }
        if (rows.length >= 400) break;
      }
    }
    const meta = (name) => document.querySelector('meta[property="' + name + '"],meta[name="' + name + '"]')?.content;
    for (const key of ["og:video:secure_url", "og:video:url", "og:video", "twitter:player:stream"]) {
      const mime = key.startsWith("twitter") ? meta("twitter:player:stream:content_type") : meta("og:video:type");
      if (mime !== "text/html") add(meta(key), "Metadata", { title: meta("og:title") || baseTitle, mime,
        width: Number(meta("og:video:width")) || 0, height: Number(meta("og:video:height")) || 0,
        duration: Number(meta("video:duration") || meta("og:video:duration")) || 0 });
    }
    const players = vidEoPlayers.roots().flatMap(root => [...root.querySelectorAll("video")]);
    const playerId = players.length === 1 ? vidEoPlayers.id(players[0]) : undefined;
    for (const script of document.scripts) {
      if (!script.textContent || script.textContent.length > 1000000) continue;
      const text = script.textContent.replace(/\\\//g, "/").replace(/\\u0026/gi, "&").replace(/\\u003d/gi, "=");
      for (const match of text.matchAll(/https?:\/\/[^"'\\\s<>]+?\.(?:m3u8|mpd)(?:\?[^"'\\\s<>]*)?/gi)) {
        add(match[0], "Player config", { title: baseTitle, playerId, trustedVideo: true });
      }
    }
    function inspect(value, depth = 0) {
      if (!value || typeof value !== "object" || depth > 20 || rows.length >= 500) return;
      if ([value["@type"]].flat().some(t => typeof t === "string" && /(?:^|\/)VideoObject$/i.test(t))) {
        add(value.contentUrl, "Metadata", { title: String(value.name || baseTitle).slice(0, 160),
          width: parseInt(value.width) || 0, height: parseInt(value.height) || 0,
          mime: typeof value.encodingFormat === "string" ? value.encodingFormat : "", trustedVideo: true,
          isoDuration: value.duration, contentSize: value.contentSize });
      }
      for (const child of Object.values(value)) if (typeof child === "object") inspect(child, depth + 1);
    }
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (script.textContent.length < 1000000) {
        try { inspect(JSON.parse(script.textContent)); } catch { /* Malformed structured data. */ }
      }
    }
    for (const entry of performance.getEntriesByType("resource").slice(-500)) {
      if (performance.timeOrigin + entry.startTime < since) continue;
      if (!(/^(?:video\/|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml))/i.test(entry.contentType || "") ||
          entry.initiatorType === "video" || /\.(?:mp4|m4v|webm|mov|ogv|mkv|avi|m3u8|mpd)(?:[?#]|$)/i.test(entry.name))) continue;
      add(entry.name, "Resource", { mime: entry.contentType, trustedVideo: entry.initiatorType === "video",
        size: entry.responseStatus === 200 ? entry.encodedBodySize : 0 });
    }
  }
  for (const row of rows.filter(r => probeBlobs && r.url.startsWith("blob:") && r.source === "Player")) {
    if (!blobs.has(row.url)) blobs.set(row.url, (async () => {
      try {
        const reply = await fetch(row.url, { headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(1800) });
        const size = Number(reply.headers.get("Content-Range")?.match(/\/(\d+)$/)?.[1] || reply.headers.get("Content-Length"));
        await reply.body?.cancel();
        if (reply.ok) return { kind: "blob", size, mime: reply.headers.get("Content-Type") };
      } catch { /* A MediaSource or revoked object URL has no fetchable file. */ }
      return { kind: "stream" };
    })());
  }
  await Promise.all(rows.map(async row => {
    if (blobs.has(row.url)) Object.assign(row, await blobs.get(row.url));
  }));
  return { rows, url: location.href };
}

export function saveBlob(url, filename) {
  if (!url.startsWith("blob:")) throw new Error("The player changed. Scan again.");
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.documentElement.append(link);
  link.click();
  link.remove();
}
