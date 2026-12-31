import { formatBytes, sourceLink } from "./catalog.js";
import { clearStage, lockKey } from "./sessions.js";
import { nativeProgress } from "./helper-results.js";

const list = document.getElementById("list");
const status = document.getElementById("status");
const filter = document.getElementById("media-filter");
let previous, refreshing = false;
async function showTransfer(id) {
  const url = chrome.runtime.getURL("transfer.html") + "#" + id;
  const tabs = await chrome.tabs.query({ url: chrome.runtime.getURL("transfer.html") + "*" });
  const tab = tabs.find(t => t.url === url);
  if (!tab) { await chrome.tabs.create({ url }); return; }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

async function forget(key, item) {
  if (item.native && item.state !== "complete" && (item.trackBytes > 0 || item.staged)) {
    if (!confirm("Discard the partial yt-dlp download and remove this entry?")) return;
    const reply = await chrome.runtime.sendNativeMessage("org.video.downloader", { action: "discard", id: item.id })
      .catch(error => ({ message: error.message }));
    if (reply?.type !== "discarded") throw new Error("Could not remove the helper's partial files. " + (reply?.message || ""));
  }
  if (item.kind === "direct" || item.state === "complete" || item.native) {
    if (item.kind === "hls" && !item.native) await clearStage(item.id);
    await chrome.storage.local.remove(key);
    return;
  }
  await navigator.locks.request(lockKey(item.id), { ifAvailable: true }, async lock => {
    if (!lock) throw new Error("Close the transfer tab before removing this entry.");
    if (item.total && item.state !== "complete" && !confirm("Discard the downloaded parts and remove this entry?")) return;
    await clearStage(item.id);
    await chrome.storage.local.remove(key);
  });
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const selected = filter.value;
    const records = Object.entries(await chrome.storage.local.get(null)).filter(([k, j]) => /^(job|direct):/.test(k) && (j.state !== "new" || j.total)
      && (selected === "all" || selected === (j.mediaType || "video")))
      .sort((a, b) => b[1].created - a[1].created);
    const locks = new Set((await navigator.locks.query()).held.map(l => l.name));
    const rows = await Promise.all(records.map(async ([key, item]) => {
      const chromeId = item.kind === "direct" ? item.id : item.chromeId;
      const direct = chromeId ? (await chrome.downloads.search({ id: chromeId }))[0] : null;
      return { key, item, direct, open: locks.has(lockKey(item.id)) };
    }));
    const signature = JSON.stringify([selected, rows]);
    if (signature === previous) return;
    previous = signature;
    const focus = document.activeElement?.dataset.action;
    list.replaceChildren();
    if (!rows.length) status.textContent = selected === "all" ? "Your Quarry downloads will appear here." : "No " + selected + " downloads yet.";
    else status.textContent = "";
    for (const { key, item, direct, open } of rows) {
      const card = document.createElement("article"), title = document.createElement("h2");
      card.className = "surface";
      title.textContent = item.title || direct?.filename?.split(/[/\\]/).pop() || "Video download";
      const info = document.createElement("p"); info.className = "details";
      const actions = document.createElement("div"); actions.className = "controls";
      const progress = document.createElement("progress");
      progress.setAttribute("aria-label", "Download progress");
      progress.hidden = true;
      const showProgress = (value, total) => {
        progress.hidden = false;
        if (total > 0) { progress.max = total; progress.value = value || 0; }
      };
      const button = (name, run) => {
        const b = document.createElement("button"); b.textContent = name; b.className = "quiet";
        b.dataset.action = key + name;
        b.onclick = async () => {
          b.disabled = true;
          try { await run(); await refresh(); } catch (error) { status.textContent = error.message; }
          finally { b.disabled = false; }
        };
        actions.append(b);
      };
      if (item.kind === "direct") {
        const state = direct?.error === "USER_CANCELED" ? "Canceled" : direct?.paused ? "Paused" :
          ({ in_progress: "Downloading", complete: "Complete", interrupted: "Interrupted" })[direct?.state];
        const eta = (Date.parse(direct?.estimatedEndTime) - Date.now()) / 1000;
        info.textContent = [state || "Removed from Chrome Downloads", item.mediaType === "image" ? "Image" : "Video",
          item.format?.toUpperCase(), "Chrome", formatBytes(direct?.bytesReceived),
          direct?.totalBytes > 0 && "of " + formatBytes(direct.totalBytes),
          state === "Downloading" && eta > 0 && Math.ceil(eta) + " s left",
          state === "Interrupted" && direct.error].filter(Boolean).join(" · ");
        if (state === "Downloading" || (direct?.canResume && direct.totalBytes > 0)) showProgress(direct.bytesReceived, direct.totalBytes);
        if (direct?.state === "in_progress" && !direct.paused) button("Pause", () => chrome.downloads.pause(item.id));
        if (direct?.state === "in_progress" || direct?.canResume) button("Cancel download", async () => {
          if (confirm("Cancel this download?")) await chrome.downloads.cancel(item.id);
        });
        if (direct?.canResume) button("Resume", () => chrome.downloads.resume(item.id));
        if (direct?.state === "interrupted" && !direct.canResume) info.textContent += ". Scan the page again to start a new download.";
        if (direct?.state === "complete" && direct.exists) button("Show in folder", () => chrome.downloads.show(item.id));
        if (direct?.state !== "in_progress") button("Remove from list", () => forget(key, item));
      } else {
        let state = item.state;
        if (state === "downloading" && !open) state = "paused";
        info.textContent = [({ "new": "Paused", ready: "Ready to save", complete: "Complete",
          paused: "Paused", downloading: "Downloading" })[state], "Video", item.native ? "yt-dlp" : "Quarry",
          item.total && (item.next || 0) + "/" + item.total + " parts", formatBytes(item.bytes),
          state === "downloading" && !item.native && item.speed && formatBytes(item.speed) + "/s",
          state === "downloading" && item.progress?.stage ? nativeProgress(item.progress) :
            item.native && state !== "complete" && item.trackBytes && ("Current track " + formatBytes(item.trackBytes) +
            (item.trackTotal ? " of " + formatBytes(item.trackTotal) : "")), item.filename?.split(/[/\\]/).pop()].filter(Boolean).join(" · ");
        if (state !== "complete") {
          button(state === "paused" && !open ? "Resume transfer" : "Open transfer", () => showTransfer(item.id));
          if (item.native && (state === "downloading" || item.trackTotal > 0)) showProgress(item.trackBytes, item.trackTotal);
          else if (item.total) showProgress(item.next, item.total);
        }
        if (state === "paused" && item.kind === "hls" && !item.native && item.page?.url && item.next < item.total) {
          button("Find fresh link & resume", async () => {
            await showTransfer(item.id);
            await chrome.storage.session.set({ ["recover:" + item.id]: Date.now() });
          });
        }
        if (direct?.exists && direct.state === "complete") button("Show in folder", () => chrome.downloads.show(direct.id));
        if (state === "complete" || !open) {
          const partial = state !== "complete" && (item.native ? item.trackBytes > 0 || item.staged : item.total);
          button(partial ? "Discard partial download" : "Remove from list", () => forget(key, item));
        }
      }
      card.append(title, info, progress);
      const origin = sourceLink(item);
      if (origin) card.append(origin);
      card.append(actions); list.append(card);
    }
    if (focus) [...list.querySelectorAll("button")].find(b => b.dataset.action === focus)?.focus();
  } catch (error) { status.textContent = error.message; }
  finally { refreshing = false; }
}
filter.addEventListener("change", refresh);
document.getElementById("chrome-downloads").onclick = async () => {
  try { await chrome.tabs.create({ url: "chrome://downloads/" }); }
  catch (error) { status.textContent = error.message; }
};
refresh();
setInterval(refresh, 1000);
