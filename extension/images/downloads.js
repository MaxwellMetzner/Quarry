import { fetchMediaHeaders } from "../media-headers.js";
import { downloadFile } from "../downloads.js";
import { safeName } from "../catalog.js";

const OFFSCREEN_DOCUMENT = "images/offscreen.html";
const DOWNLOAD_DIR = "FrameHarbor";
const SUPPORTED_CONVERSIONS = new Set(["webp", "png", "jpg", "bmp", "ico", "avif"]);

const extensionsByMime = new Map(Object.entries({
  "image/avif": "avif", "image/bmp": "bmp", "image/gif": "gif", "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico", "image/jpeg": "jpg", "image/png": "png", "image/svg+xml": "svg", "image/webp": "webp"
}));
const imageExtensions = new Set(extensionsByMime.values());

export async function probeImage(url) {
  if (url.startsWith("data:")) return { contentType: url.slice(5).split(/[;,]/, 1)[0].toLowerCase() };
  const head = await fetchMediaHeaders(url, AbortSignal.timeout(10000)).catch(() => null);
  if (head?.contentType || head?.contentLength) return head;
  return await fetchMediaHeaders(url, AbortSignal.timeout(10000), true).catch(() => null) || {};
}

export async function saveOriginal(message, page) {
  const url = message.url;
  const info = await probeImage(url);
  const fromPath = url.startsWith("data:") ? "" : (new URL(url).pathname.match(/\.([a-z\d]+)$/i)?.[1] || "").toLowerCase().replace(/^jpeg$/, "jpg");
  const extension = extensionsByMime.get(info.contentType) || (imageExtensions.has(fromPath) ? fromPath : "img");
  const filename = makeDownloadFilename({
    url,
    filenameBase: message.filenameBase,
    extension
  });

  const downloadId = await downloadFile({ url, filename, saveAs: false },
    { mediaType: "image", format: extension, title: message.title || filename.split("/").pop(), page });
  return { downloadId, filename };
}

export async function convertAndSave(message, page) {
  const url = message.url;
  const format = normalizeFormat(message.format);

  await ensureOffscreenDocument();
  const converted = await chrome.runtime.sendMessage({
    type: "IMAGE_INSPECTOR_CONVERT",
    target: "IMAGE_INSPECTOR_OFFSCREEN",
    url,
    format
  });

  if (!converted || converted.ok === false || !converted.objectUrl) {
    throw new Error((converted && converted.error) || "Image conversion failed.");
  }

  const filename = makeDownloadFilename({
    url,
    filenameBase: message.filenameBase,
    extension: converted.extension || format
  });

  let downloadId;
  try {
    downloadId = await downloadFile({ url: converted.objectUrl, filename, saveAs: false },
      { mediaType: "image", format, title: message.title || filename.split("/").pop(), page });
  } catch (error) {
    await releaseConversion(converted.objectUrl);
    throw error;
  }
  // A tiny conversion may already be complete by the time the ID is recorded.
  await chrome.storage.session.set({ ["converted:" + downloadId]: converted.objectUrl });
  await checkConversion(downloadId);
  return {
    downloadId,
    filename,
    width: converted.width,
    height: converted.height,
    mime: converted.mime
  };
}

export async function getConversionFormats() {
  await ensureOffscreenDocument();
  const result = await chrome.runtime.sendMessage({
    type: "IMAGE_INSPECTOR_GET_FORMATS",
    target: "IMAGE_INSPECTOR_OFFSCREEN"
  });
  if (!result || result.ok === false || !Array.isArray(result.formats)) {
    return { formats: ["webp", "png", "jpg", "bmp", "ico"] };
  }
  return { formats: result.formats };
}

let creating;
function ensureOffscreenDocument() {
  creating ??= (async () => {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT)] });
    if (!contexts.length) await chrome.offscreen.createDocument({ url: OFFSCREEN_DOCUMENT, reasons: ["BLOBS"],
      justification: "Convert selected images and hold their bytes until Chrome finishes saving them." });
  })().finally(() => { creating = null; });
  return creating;
}

function releaseConversion(url) {
  return chrome.runtime.sendMessage({ target: "IMAGE_INSPECTOR_OFFSCREEN", type: "RELEASE_IMAGE", url }).catch(() => {});
}

async function checkConversion(id, erased = false) {
  const key = "converted:" + id;
  const url = (await chrome.storage.session.get(key))[key];
  if (!url) return;
  const [item] = erased ? [] : await chrome.downloads.search({ id });
  if (item && (item.state === "in_progress" || item.canResume)) return;
  await releaseConversion(url);
  await chrome.storage.session.remove(key);
}
chrome.downloads.onChanged.addListener(change => {
  if (["complete", "interrupted"].includes(change.state?.current)) checkConversion(change.id).catch(console.warn);
});
chrome.downloads.onErased.addListener(id => checkConversion(id, true).catch(console.warn));

function normalizeFormat(format) {
  const normalized = String(format || "").toLowerCase();
  if (!SUPPORTED_CONVERSIONS.has(normalized)) {
    throw new Error(`Unsupported conversion format: ${format}`);
  }
  return normalized;
}

function makeDownloadFilename({ url, filenameBase, extension }) {
  let base = filenameBase;
  if (!base && !url.startsWith("data:")) {
    const segment = new URL(url).pathname.split("/").pop() || "";
    try { base = decodeURIComponent(segment); } catch { base = segment; }
    base = base.replace(/\.[a-z0-9]{1,8}$/i, "");
  }
  return DOWNLOAD_DIR + "/" + safeName(base || "Image") + "." + extension;
}
