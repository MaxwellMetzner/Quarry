export function responseBytes(status, length, range) {
  const bytes = Number(status === 206 ? range?.match(/\/(\d+)$/)?.[1] : length);
  return Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
}

export async function fetchMediaHeaders(url, signal, byteRange = false) {
  const reply = await fetch(url, { method: byteRange ? "GET" : "HEAD", credentials: "include", signal,
    ...(byteRange && { headers: { Range: "bytes=0-0" } }) });
  if (reply.body) reply.body.cancel().catch(() => {});
  if (!reply.ok) return null;
  const contentType = (reply.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const contentLength = responseBytes(reply.status, reply.headers.get("content-length"), reply.headers.get("content-range"));
  return { contentType, contentLength };
}

// This also runs in the player frame to check blob URLs, so it must be self-contained.
export async function checkMedia(url, type, timeout = 10000, signal) {
  const next = type === "video"
    ? "Play the video and scan again, choose another source, or try Find with yt-dlp."
    : "Reload the page or choose a different image source.";
  const fail = message => ({ error: message + " " + next });
  const controller = new AbortController();
  try {
    const signals = [controller.signal, AbortSignal.timeout(timeout)];
    if (signal) signals.push(signal);
    const reply = await fetch(url, { credentials: "include", signal: AbortSignal.any(signals) });
    if (!reply.ok) return fail(`The ${type} source returned HTTP ${reply.status}.`);
    const mime = (reply.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (mime === "text/html" || mime === "application/xhtml+xml") return fail("The source returned an HTML page, not media.");
    if (!reply.body) return fail(`The ${type} source returned no data.`);

    // Read a small prefix from a GET, not HEAD: some servers only send a login page on GET.
    const reader = reply.body.getReader();
    const bytes = new Uint8Array(512);
    let length = 0;
    try {
      while (length < bytes.length) {
        const { value, done } = await reader.read();
        if (done) break;
        const part = value.subarray(0, bytes.length - length);
        bytes.set(part, length);
        length += part.length;
      }
    } finally {
      await reader.cancel();
    }
    const text = new TextDecoder().decode(bytes.subarray(0, length)).trimStart();
    const markup = text.replace(/^(?:<\?xml[^>]*\?>\s*|<!--[\s\S]*?-->\s*)+/i, "");
    if (/^(?:<!doctype\s+html\b|<(?:html|head|body|script|title|meta|div|form|iframe)\b)/i.test(markup)) {
      return fail("The source returned an HTML page, not media.");
    }
    const ascii = String.fromCharCode(...bytes.subarray(0, length));
    const matches = (...signature) => length >= signature.length && signature.every((byte, i) => bytes[i] === byte);
    const riff = ascii.startsWith("RIFF");
    const box = ascii.slice(4, 8);
    const imageBrand = /^(avif|avis|heic|heix|mif1|msf1)$/.test(ascii.slice(8, 12));
    const mimeExtension = {
      "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv",
      "video/x-matroska": "mkv", "video/x-msvideo": "avi", "video/mpeg": "mpeg", "video/x-flv": "flv",
      "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp",
      "image/avif": "avif", "image/svg+xml": "svg", "image/bmp": "bmp"
    }[mime];
    const binaryExtension = box === "ftyp" ? "mp4" :
      matches(0x1a, 0x45, 0xdf, 0xa3) ? (mimeExtension || "webm") :
      ascii.startsWith("OggS") ? "ogv" : (riff && ascii.slice(8, 12) === "AVI ") ? "avi" :
      /^FLV\x01/.test(ascii) ? "flv" : matches(0, 0, 1, 0xba) ? "mpeg" : matches(0, 0, 1, 0xb3) ? "mpg" :
      ascii.startsWith("\x30\x26\xb2\x75\x8e\x66\xcf\x11") ? "wmv" : "";
    const valid = type === "image"
      ? matches(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) || matches(0xff, 0xd8, 0xff) ||
        /^GIF8[79]a/.test(ascii) || ascii.startsWith("BM") || matches(0, 0, 1, 0) ||
        (riff && ascii.slice(8, 12) === "WEBP") || (box === "ftyp" && imageBrand) ||
        /^(?:II\x2a\0|MM\0\x2a)/.test(ascii) || /^(?:<!doctype\s+svg[^>]*>\s*)?<svg(?:\s|>)/i.test(markup)
      : (box === "ftyp" && length >= 12 && !imageBrand) || ["moov", "mdat", "wide", "free"].includes(box) ||
        matches(0x1a, 0x45, 0xdf, 0xa3) || (ascii.startsWith("OggS") && ascii.includes("theora")) ||
        (riff && ascii.slice(8, 12) === "AVI ") || /^FLV\x01/.test(ascii) ||
        matches(0, 0, 1, 0xba) || matches(0, 0, 1, 0xb3) || ascii.startsWith("\x30\x26\xb2\x75\x8e\x66\xcf\x11");
    if (!valid) return fail(`The source did not return a recognizable ${type} file.`);
    return { extension: mimeExtension || binaryExtension };
  } catch (error) {
    const reason = error.name === "TimeoutError" ? "the source did not respond in time" : error.message;
    return fail(`Could not verify the ${type} source: ${reason}.`);
  } finally {
    controller.abort();
  }
}
