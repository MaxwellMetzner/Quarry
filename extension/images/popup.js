import { formatBytes } from "../catalog.js";
import { installInFrames, runInFrames } from "../frames.js";

const $ = id => document.getElementById(id);
let generation = 0;
export function resetImageScan() { generation++; }
export function showImageMode(active) {
  $("image-pick").textContent = active ? "Close inspector" : "Inspect on page";
}
function notice(message) {
  $("image-notice").textContent = message;
  $("image-notice").hidden = false;
}

function imageRow(tabId, row) {
  const card = document.createElement("article");
  const thumbnail = document.createElement("img");
  thumbnail.alt = "";
  thumbnail.loading = "lazy";
  thumbnail.referrerPolicy = "no-referrer";
  if (row.preview) thumbnail.src = row.preview;
  const info = document.createElement("div");
  const title = document.createElement("h2");
  title.textContent = row.title;
  title.title = row.title;
  const meta = document.createElement("p");
  meta.className = "source";
  meta.textContent = [row.width && row.height && (row.width + " × " + row.height),
    formatBytes(row.size), row.kind !== row.title && row.kind].filter(Boolean).join(" · ");
  info.append(title, meta);
  const save = document.createElement("button");
  save.className = "quiet";
  save.textContent = "Download";
  save.onclick = async () => {
    save.disabled = true;
    const format = $("image-format").value;
    notice("Checking image sources…");
    try {
      const [frame] = await runInFrames(tabId, async (id, format) => {
        try { return await window.frameHarborImages.saveFromToolbar(id, format); }
        catch (error) { return { error: error.message }; }
      }, [row.id, format], [row.documentId]);
      if (!Number.isInteger(frame?.result?.downloadId)) throw new Error(frame?.result?.error || "Scan again to find this image.");
      notice("Saving " + frame.result.filename + ". Open Downloads for progress.");
    } catch (error) { notice(error.message); }
    finally { save.disabled = false; }
  };
  card.append(thumbnail, info, save);
  return card;
}

export async function scanImages(tab) {
  const current = ++generation;
  const status = $("image-status"), list = $("image-results");
  list.replaceChildren();
  $("image-notice").hidden = true;
  $("image-pick").disabled = true;
  $("image-rescan").disabled = true;
  status.textContent = "Scanning for images…";
  try {
    if (!/^(https?|file):/.test(tab?.url)) throw new Error("Open a website to scan for images. For a local file, enable Allow access to file URLs in FrameHarbor’s extension details.");
    if (tab.url.startsWith("file:") && !await chrome.extension.isAllowedFileSchemeAccess()) {
      throw new Error("Enable Allow access to file URLs in FrameHarbor’s Chrome extension details, then scan again.");
    }
    const ids = await installInFrames(tab.id, "images/inspector.js");
    const frames = await runInFrames(tab.id, () => window.frameHarborImages.scanForToolbar(), [], ids);
    if (current !== generation) return;
    const rows = frames.flatMap(f => (f.result || []).map(row => ({ ...row, documentId: f.documentId })))
      .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
    status.textContent = rows.length ? rows.length + (rows.length === 1 ? " image found" : " images found") : "No images found on this page.";
    list.replaceChildren(...rows.map(row => imageRow(tab.id, row)));
    $("image-pick").disabled = false;
    const result = await chrome.runtime.sendMessage({ type: "IMAGE_INSPECTOR_GET_CONVERSION_FORMATS" });
    if (current !== generation || !result?.formats) return;
    const format = $("image-format"), previous = format.value;
    format.replaceChildren(new Option("Original", "original"), ...result.formats.map(f => new Option(f.toUpperCase(), f)));
    format.value = result.formats.includes(previous) ? previous : "original";
  } catch (error) { if (current === generation) status.textContent = error.message; }
  finally { if (current === generation) $("image-rescan").disabled = false; }
}

export function bindImageControls(getTab) {
  $("image-rescan").onclick = () => scanImages(getTab());
  $("image-pick").onclick = async () => {
    try {
      const reply = await chrome.runtime.sendMessage({ action: "toggleImages", tabId: getTab().id });
      if (!reply?.ok) throw new Error(reply?.message || "Could not open the inspector.");
      window.close();
    } catch (error) { notice(error.message); }
  };
}
