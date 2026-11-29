function attributes(line) {
  const values = {};
  for (const match of line.slice(line.indexOf(":") + 1).matchAll(/(?:^|,)([\w-]+)=("[^"]*"|[^,]*)/g)) {
    values[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return values;
}

function resource(value, base) {
  if (!value || value.includes("{$")) throw new Error("This playlist needs the site extractor.");
  const url = new URL(value, base);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Unsupported media address.");
  return url.href;
}

function byteRange(text, url, previous) {
  if (!text) return null;
  const match = /^(\d+)(?:@(\d+))?$/.exec(text);
  if (!match) throw new Error("Invalid segment byte range.");
  const start = match[2] !== undefined ? Number(match[2]) : previous?.url === url && previous.range ? previous.range.end + 1 : NaN;
  const end = start + Number(match[1]) - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) throw new Error("Invalid segment byte offset.");
  return { start, end };
}

export function parsePlaylist(text, base) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") throw new Error("The server returned a different file. Replay the video and scan again.");
  for (const line of lines) {
    if (/^#EXT-X-(?:SESSION-)?KEY:/.test(line) && attributes(line).METHOD !== "NONE") {
      throw new Error("This playlist declares encryption. Browser assembly is unavailable.");
    }
  }
  if (lines.some(line => line.startsWith("#EXT-X-STREAM-INF:"))) {
    const external = lines.filter(line => line.startsWith("#EXT-X-MEDIA:")).map(attributes).filter(a => a.URI);
    const variants = [], renditions = external.map(a => resource(a.URI, base));
    let stream;
    for (const line of lines) {
      if (line.startsWith("#EXT-X-STREAM-INF:")) stream = attributes(line);
      else if (!line.startsWith("#") && stream) {
        const [width, height] = (stream.RESOLUTION || "").split("x").map(Number);
        const audioOnly = !height && stream.CODECS && /^(?:(?:mp4a|ac-3|ec-3|opus|flac)[^,]*,?)+$/i.test(stream.CODECS);
        if (!audioOnly) variants.push({ url: resource(line, base), width, height,
          bitrate: Number(stream["AVERAGE-BANDWIDTH"] || stream.BANDWIDTH) || 0,
          audioUrls: external.filter(a => a.TYPE === "AUDIO" && a["GROUP-ID"] === stream.AUDIO).map(a => resource(a.URI, base)),
          separate: external.some(a => ["AUDIO", "VIDEO"].includes(a.TYPE) && stream[a.TYPE] === a["GROUP-ID"]) });
        else renditions.push(resource(line, base));
        stream = null;
      }
    }
    if (!variants.length) throw new Error("The playlist lists no video variants.");
    return { renditions, variants: variants.sort((a, b) => (b.height || 0) - (a.height || 0) || b.bitrate - a.bitrate) };
  }
  if (!lines.includes("#EXT-X-ENDLIST")) throw new Error("This stream is still live. A completed playlist is required.");
  if (lines.some(line => /^#EXT-X-(?:DISCONTINUITY$|GAP$|I-FRAMES-ONLY$|SKIP:)/.test(line))) {
    throw new Error("This playlist needs a media-aware merge. Use the site extractor.");
  }
  const parts = [];
  let rangeText, previous, map, duration = 0, segmentDuration = null, sequence = 0;
  for (const line of lines.slice(1)) {
    if (line.startsWith("#EXT-X-MAP:")) {
      const a = attributes(line);
      const url = resource(a.URI, base);
      const next = { url, range: byteRange(a.BYTERANGE, url, map) };
      if (map && JSON.stringify(next) !== JSON.stringify(map)) throw new Error("The initialization data changes. Use the site extractor.");
      if (!map) parts.push(next);
      map = next;
    } else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) sequence = Number(line.split(":")[1]);
    else if (line.startsWith("#EXT-X-BYTERANGE:")) rangeText = line.slice(17);
    else if (line.startsWith("#EXTINF:")) {
      segmentDuration = parseFloat(line.slice(8));
      if (!Number.isFinite(segmentDuration) || segmentDuration <= 0) throw new Error("Invalid segment duration.");
      duration += segmentDuration;
    } else if (!line.startsWith("#")) {
      if (segmentDuration === null) throw new Error("A media segment is missing its duration tag.");
      const url = resource(line, base);
      previous = { url, range: byteRange(rangeText, url, previous), duration: segmentDuration };
      parts.push(previous);
      segmentDuration = null;
      rangeText = undefined;
    }
  }
  if (!previous || segmentDuration !== null) throw new Error("The playlist is incomplete.");
  return { parts, duration, mediaUrl: base, sequence, ext: map ? "mp4" : "ts" };
}

// Ignore recognized signing parameters only for identity comparisons. Fetch the original URLs verbatim.
export function mediaIdentity(raw) {
  const url = new URL(raw);
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:token|access_token|auth_token|sig|signature|exp|expires|policy|key-pair-id|hdnts|hdnea|x-amz-(?:algorithm|credential|date|expires|signedheaders|signature|security-token)|x-goog-(?:algorithm|credential|date|expires|signedheaders|signature))$/i.test(key)) {
      url.searchParams.delete(key);
    }
  }
  url.hash = "";
  url.searchParams.sort();
  return url.href;
}

export function sameLayout(old, fresh) {
  return old.ext === fresh.ext && old.duration === fresh.duration && old.parts.length === fresh.parts?.length &&
    (old.sequence === undefined || old.sequence === fresh.sequence) &&
    old.parts.every((part, i) => {
      const next = fresh.parts[i];
      return mediaIdentity(part.url) === mediaIdentity(next.url) &&
        part.range?.start === next.range?.start && part.range?.end === next.range?.end &&
        (part.duration === undefined || part.duration === next.duration);
    });
}

export async function readManifestText(url, signal) {
  const response = await fetch(url, { credentials: "include", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
  if (!response.ok) throw new Error("Playlist request returned HTTP " + response.status + ". Replay the video and scan again.");
  const reader = response.body.getReader();
  let text = "", size = 0;
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4 * 1024 * 1024) throw new Error("This playlist is too large for browser assembly.");
      text += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel(); }
  return { text: text + decoder.decode(), url: response.url };
}

export async function readPlaylist(url, signal) {
  const manifest = await readManifestText(url, signal);
  return parsePlaylist(manifest.text, manifest.url);
}

export async function writePart(part, ext, index, writable, signal) {
  try {
    const headers = part.range ? { Range: "bytes=" + part.range.start + "-" + part.range.end } : {};
    const response = await fetch(part.url, { credentials: "include", cache: "no-store", headers, signal });
    if (!response.ok) throw new Error("Segment request returned HTTP " + response.status + ".");
    if (part.range) {
      const expected = "bytes " + part.range.start + "-" + part.range.end + "/";
      if (response.status !== 206 || !response.headers.get("Content-Range")?.startsWith(expected)) {
        throw new Error("The server did not return the requested byte range.");
      }
    } else if (response.status !== 200) throw new Error("The server returned an incomplete segment.");

    const reader = response.body.getReader();
    const prefix = new Uint8Array(8);
    let count = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (count < prefix.length) {
          prefix.set(value.subarray(0, prefix.length - count), count);
          if (count + value.length >= prefix.length) {
            const box = String.fromCharCode(...prefix.slice(4));
            const mp4Boxes = index === 0 ? ["ftyp", "moov", "free"] : ["styp", "sidx", "moof", "emsg", "prft", "free"];
            if (ext === "mp4" ? !mp4Boxes.includes(box) : prefix[0] !== 0x47) {
              throw new Error("The server returned an unsupported media container.");
            }
          }
        }
        await writable.write(value);
        count += value.length;
      }
    } finally { await reader.cancel(); }
    if (count < prefix.length || (part.range && count !== part.range.end - part.range.start + 1)) {
      throw new Error("A segment was incomplete. Try the download again.");
    }
    signal.throwIfAborted();
    await writable.close();
    return count;
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
}
