import { convertAndSave, getConversionFormats, probeImage, saveOriginal } from "./downloads.js";
import { installInFrames, runInFrames } from "../frames.js";
import { inspectorStyles } from "../inspector-styles.js";

export async function setImageMode(tabId, token, documentIds) {
  const ids = token ? await installInFrames(tabId, "images/inspector.js", documentIds) : documentIds;
  const styles = token ? await inspectorStyles() : null;
  await runInFrames(tabId, (value, css) => window.frameHarborImages?.setEnabled(value, css), [token, styles], ids);
}

async function checkImageAddress(url, frameUrl) {
  const address = new URL(url);
  if (address.username || address.password || !(["http:", "https:"].includes(address.protocol) ||
      /^data:image\//i.test(url) || (address.protocol === "file:" && frameUrl?.startsWith("file:")))) {
    throw new Error("Choose an image from this page.");
  }
  if (address.protocol === "file:" && !await chrome.extension.isAllowedFileSchemeAccess()) {
    throw new Error("Enable Allow access to file URLs in FrameHarbor’s extension details.");
  }
}

export function registerImageActions(toggle) {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({ id: "inspect-images", title: "Inspect images with FrameHarbor",
        contexts: ["page", "image", "video"], documentUrlPatterns: ["http://*/*", "https://*/*", "file:///*"] });
      chrome.contextMenus.create({ id: "save-image", title: "Save original image with FrameHarbor", contexts: ["image"],
        documentUrlPatterns: ["http://*/*", "https://*/*", "file:///*"] });
    });
  });
  chrome.commands.onCommand.addListener(async (command, tab) => {
    if (command !== "toggle-inspector") return;
    tab ??= (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (tab?.id >= 0) toggle(tab).catch(console.warn);
  });
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (tab?.id == null) return;
    if (info.menuItemId === "inspect-images") toggle(tab).catch(console.warn);
    if (info.menuItemId !== "save-image" || !info.srcUrl) return;
    (async () => {
      if (info.srcUrl.startsWith("blob:")) {
        const target = { tabId: tab.id, frameIds: [info.frameId || 0] };
        const [frame] = await chrome.scripting.executeScript({ target, files: ["images/inspector.js"] });
        await runInFrames(tab.id, url => window.frameHarborImages.saveOriginalUrl(url), [info.srcUrl], [frame.documentId]);
      } else {
        await checkImageAddress(info.srcUrl, info.frameUrl || info.pageUrl);
        await saveOriginal({ url: info.srcUrl }, { url: tab.url || info.pageUrl, title: tab.title });
      }
    })().catch(console.warn);
  });
  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m.target || !["IMAGE_INSPECTOR_PROBE", "IMAGE_INSPECTOR_DOWNLOAD", "IMAGE_INSPECTOR_CONVERT_AND_DOWNLOAD",
      "IMAGE_INSPECTOR_GET_CONVERSION_FORMATS"].includes(m.type)) return;
    const pageFrame = sender.tab && /^(https?|file):/.test(sender.url);
    const popup = sender.url?.split("#")[0] === chrome.runtime.getURL("popup.html");
    if (!pageFrame && !(popup && m.type === "IMAGE_INSPECTOR_GET_CONVERSION_FORMATS")) return;
    (async () => {
      if (m.type === "IMAGE_INSPECTOR_GET_CONVERSION_FORMATS") return getConversionFormats();
      await checkImageAddress(m.url, sender.url);
      if (m.type === "IMAGE_INSPECTOR_PROBE") return { info: await probeImage(m.url) };
      const page = { url: sender.tab.url, title: sender.tab.title };
      return m.type === "IMAGE_INSPECTOR_DOWNLOAD" ? saveOriginal(m, page) : convertAndSave(m, page);
    })().then(result => respond({ ok: true, ...result }), error => respond({ ok: false, error: error.message }));
    return true;
  });
}
