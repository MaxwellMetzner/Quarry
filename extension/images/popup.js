import { formatBytes } from "../catalog.js";
import { installInFrames, runInFrames } from "../frames.js";
import { qualityMenu, setQualityOptions } from "../quality-menu.js";
import { resultCard } from "../result-card.js";

const $ = id => document.getElementById(id);
let generation = 0;
const preview = $("image-preview");
const previewImage = preview.querySelector("img");
const previewError = preview.querySelector("[role=status]");
$("close-preview").onclick = () => preview.close();
previewImage.onerror = () => { previewError.hidden = false; };
preview.onclose = () => { if (!preview.open) previewImage.removeAttribute("src"); };
export function resetImageScan() {
  generation++;
  if (preview.open) preview.close();
}
function notice(message) {
  $("image-notice").textContent = message;
  $("image-notice").hidden = false;
}

function imageRow(tabId, row) {
  const { card, action: save, info } = resultCard(row.title);
  const expand = document.createElement("button");
  expand.className = "result-thumbnail quiet";
  expand.setAttribute("aria-label", "Enlarge preview: " + row.title);
  expand.title = "Enlarge preview";
  const thumbnail = document.createElement("img");
  thumbnail.alt = "";
  thumbnail.loading = "lazy";
  thumbnail.referrerPolicy = "no-referrer";
  expand.append(thumbnail);
  expand.onclick = () => {
    $("preview-title").textContent = row.title;
    previewError.hidden = true;
    previewImage.src = thumbnail.src;
    preview.showModal();
  };
  const meta = document.createElement("p");
  meta.className = "result-meta";
  function showSource(source) {
    if (source.preview) thumbnail.src = source.preview; else thumbnail.removeAttribute("src");
    expand.disabled = !source.preview;
    meta.textContent = [source.width && source.height ? source.width + " × " + source.height : source.descriptor,
      formatBytes(source.size), row.kind !== row.title && row.kind].filter(Boolean).join(" · ");
  }
  showSource(row);
  info.append(meta);
  let selected = "auto";
  if (row.sources.length > 1 || row.canCheck) {
    let checked = false;
    const choices = () => [{ id: "auto", label: "Best available" }, ...row.sources.map(s => ({
      id: s.id, label: [s.width && s.height ? s.width + " × " + s.height : s.descriptor,
        s.type !== "Unknown" && s.type, s.current ? "Displayed" : s.label].filter(Boolean).join(" · ") || "Source"
    }))];
    const update = value => {
      selected = value;
      showSource(row.sources.find(s => s.id === selected) || (checked ? row.sources[0] : row));
    };
    const quality = qualityMenu(row.title, choices(), selected, update);
    const controls = document.createElement("div");
    controls.className = "result-options";
    info.append(controls);
    const check = document.createElement("button");
    check.className = "text-button check-sizes";
    check.textContent = "Check sizes";
    check.onclick = async () => {
      check.disabled = true;
      check.textContent = "Checking…";
      try {
        const [frame] = await runInFrames(tabId, id => window.frameHarborImages.checkToolbarSources(id), [row.id], [row.documentId]);
        if (!frame?.result) throw new Error("Scan the page again to check these sizes.");
        row.sources = frame.result;
        checked = true;
        setQualityOptions(quality, choices(), selected);
        update(selected);
        check.remove();
      } catch (error) { notice(error.message); check.disabled = false; check.textContent = "Check sizes"; }
    };
    controls.append(quality, check);
  }
  save.onclick = async () => {
    save.disabled = true;
    const format = $("image-format").value;
    notice(selected === "auto" ? "Checking image sources…" : "Saving the selected rendition…");
    try {
      const [frame] = await runInFrames(tabId, async (id, format, source) => {
        try { return await window.frameHarborImages.saveFromToolbar(id, format, source); }
        catch (error) { return { error: error.message }; }
      }, [row.id, format, selected], [row.documentId]);
      if (!Number.isInteger(frame?.result?.downloadId)) throw new Error(frame?.result?.error || "Scan again to find this image.");
      notice("Saving " + frame.result.filename + ". Open Downloads for progress.");
    } catch (error) { notice(error.message); }
    finally { save.disabled = false; }
  };
  card.prepend(expand);
  return card;
}

export async function scanImages(tab) {
  const current = ++generation;
  const status = $("image-status"), list = $("image-results");
  list.replaceChildren();
  $("image-notice").hidden = true;
  $("scan-progress").hidden = false;
  $("rescan").disabled = true;
  status.textContent = "Scanning for images…";
  try {
    if (!/^(https?|file):/.test(tab?.url)) throw new Error("Open a website to scan for images. For a local file, enable Allow access to file URLs in Quarry’s extension details.");
    if (tab.url.startsWith("file:") && !await chrome.extension.isAllowedFileSchemeAccess()) {
      throw new Error("Enable Allow access to file URLs in Quarry’s Chrome extension details, then scan again.");
    }
    const ids = await installInFrames(tab.id, "images/inspector.js");
    if (current !== generation) return;
    const frames = await runInFrames(tab.id, () => window.frameHarborImages.scanForToolbar(), [], ids);
    if (current !== generation) return;
    const rows = frames.flatMap(f => (f.result || []).map(row => ({ ...row, documentId: f.documentId })))
      .sort((a, b) => b.area - a.area);
    status.textContent = rows.length ? rows.length + (rows.length === 1 ? " image found" : " images found") : "No images found on this page.";
    list.replaceChildren(...rows.map(row => imageRow(tab.id, row)));
    const result = await chrome.runtime.sendMessage({ type: "IMAGE_INSPECTOR_GET_CONVERSION_FORMATS" });
    if (current !== generation || !result?.formats) return;
    const format = $("image-format"), previous = format.value;
    format.replaceChildren(new Option("Original", "original"), ...result.formats.map(f => new Option(f.toUpperCase(), f)));
    format.value = result.formats.includes(previous) ? previous : "original";
  } catch (error) { if (current === generation) status.textContent = error.message; }
  finally {
    if (current === generation) {
      $("scan-progress").hidden = true;
      $("rescan").disabled = false;
    }
  }
}
