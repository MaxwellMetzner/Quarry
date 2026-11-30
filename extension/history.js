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
  if (item.kind === "direct") { await chrome.storage.local.remove(key); return; }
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
      const direct = item.kind === "direct" ? (await chrome.downloads.search({ id: item.id }))[0] : null;
      return { key, item, direct, open: locks.has(lockKey(item.id)) };
    }));
    const signature = JSON.stringify([selected, rows]);
    if (signature === previous) return;
    previous = signature;
    const focus = document.activeElement?.dataset.action;
    list.replaceChildren();
    if (!rows.length) status.textContent = selected === "all" ? "Your FrameHarbor downloads will appear here." : "No " + selected + " downloads yet.";
    else status.textContent = "";
    for (const { key, item, direct, open } of rows) {
      const card = document.createElement("article"), title = document.createElement("h2");
      card.className = "surface";
      title.textContent = item.title || direct?.filename?.split(/[/\\]/).pop() || "Video download";
      const info = document.createElement("p"); info.className = "details";
      const actions = document.createElement("div"); actions.className = "controls";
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
        const state = direct?.paused ? "Paused" : ({ in_progress: "Downloading", complete: "Complete", interrupted: "Interrupted" })[direct?.state];
        info.textContent = [state || "Removed from Chrome Downloads", item.mediaType === "image" ? "Image" : "Video",
          item.format?.toUpperCase(), "Chrome", formatBytes(direct?.bytesReceived),
          direct?.totalBytes > 0 && "of " + formatBytes(direct.totalBytes), direct?.error].filter(Boolean).join(" · ");
        if (direct?.state === "in_progress" && !direct.paused) button("Pause", () => chrome.downloads.pause(item.id));
        if (direct?.canResume) button("Resume", () => chrome.downloads.resume(item.id));
        if (direct?.state === "interrupted" && !direct.canResume) info.textContent += ". Scan the page again to start a new download.";
        if (direct?.state === "complete" && direct.exists) button("Show in folder", () => chrome.downloads.show(item.id));
        if (direct?.state !== "in_progress") button("Forget", () => forget(key, item));
      } else {
        let state = item.state;
        if (state === "downloading" && !open) state = "paused";
        info.textContent = [({ "new": "Paused", ready: "Ready to save", complete: "Complete",
          paused: "Paused", downloading: "Downloading" })[state], item.native ? "yt-dlp" : item.kind.toUpperCase(),
          item.total && (item.next || 0) + "/" + item.total + " parts", formatBytes(item.bytes),
          state === "downloading" && item.progress?.stage ? nativeProgress(item.progress) :
            item.native && state !== "complete" && item.trackBytes && ("Current track " + formatBytes(item.trackBytes) +
            (item.trackTotal ? " of " + formatBytes(item.trackTotal) : "")), item.filename].filter(Boolean).join(" · ");
        if (state !== "complete") button(open ? "Open transfer" : state === "paused" ? "Resume transfer" : "Open transfer", () => showTransfer(item.id));
        if (state === "paused" && item.kind === "hls" && !item.native && item.page?.url && item.next < item.total) {
          button("Find fresh link & resume", async () => {
            await showTransfer(item.id);
            await chrome.storage.session.set({ ["recover:" + item.id]: Date.now() });
          });
        }
        if (!open) button("Forget", () => forget(key, item));
      }
      card.append(title, info);
      const origin = sourceLink(item);
      if (origin) card.append(origin);
      card.append(actions); list.append(card);
    }
    if (focus) [...list.querySelectorAll("button")].find(b => b.dataset.action === focus)?.focus();
  } catch (error) { status.textContent = error.message; }
  finally { refreshing = false; }
}
filter.addEventListener("change", refresh);
refresh();
setInterval(refresh, 1000);
