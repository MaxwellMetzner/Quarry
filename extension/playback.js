// This function runs in an isolated world. Discover across frames, then activate exactly one target.
export async function playbackTarget(selected, playerId) {
  const targets = [];
  const controls = 'video, button, [role="button"], input[type="button"]';
  const picked = playerId && vidEoPlayers.pickedPlayer(playerId);
  const roots = playerId ? (picked ? [picked] : []) : vidEoPlayers.roots();
  for (const root of roots) {
    const elements = root.querySelectorAll(controls);
    for (const el of picked ? [picked, ...elements] : elements) {
      const rect = el.getBoundingClientRect();
      const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
      const right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
      if (right <= left || bottom <= top || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      let kind, label = "";
      if (el.localName === "video") {
        if (!el.currentSrc && !el.src && !el.srcObject && !el.querySelector("source[src]")) continue;
        kind = el.paused || el.ended ? "video" : "playing";
      } else {
        if (!vidEoPlayers.isPlay(el)) continue;
        label = el.getAttribute("aria-label") || el.title || el.textContent;
        if (el.parentElement?.querySelector("audio") && !el.parentElement.querySelector("video")) continue;
        const hit = el.getRootNode().elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (!hit || !el.contains(hit)) continue;
        kind = "button";
      }
      if (playerId && vidEoPlayers.id(el) !== playerId) continue;
      targets.push({ el, kind, label, area: (right - left) * (bottom - top) });
    }
  }
  if (!selected) return targets.map(({ kind, label, area }, index) => ({ index, kind, label, area }));
  const target = targets[selected.index];
  if (!target || target.kind !== selected.kind || target.label !== selected.label) return "changed";
  if (target.kind === "playing") return "playing";
  if (target.kind === "button") { target.el.click(); return "requested"; }
  try {
    return await Promise.race([target.el.play().then(() => "playing"),
      new Promise(resolve => setTimeout(() => resolve("requested"), 1500))]);
  } catch { return "blocked"; }
}

export async function requestPlayback(tabId, selected) {
  const key = "tab:" + tabId;
  const before = (await chrome.storage.session.get(key))[key]?.rows || [];
  const seen = new Set(before.map(row => row.url));
  const target = selected ? { tabId, documentIds: [selected.documentId] } : { tabId, allFrames: true };
  await chrome.scripting.executeScript({ target, files: ["frame-players.js"] });
  const frames = await chrome.scripting.executeScript({ target, func: playbackTarget, args: [null, selected?.playerId || null] });
  const priority = { button: 3, video: 2, playing: 1 };
  const [best] = frames.flatMap(f => (f.result || []).map(t => ({ ...t, documentId: f.documentId })))
    .sort((a, b) => priority[b.kind] - priority[a.kind] || b.area - a.area);
  if (!best) return "missing";
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [best.documentId] }, func: playbackTarget, args: [best, selected?.playerId || null],
  });
  if (frame.result === "playing" || frame.result === "requested") {
    // Read once after subscribing as the player can request a manifest during the click itself.
    await new Promise(resolve => {
      function done() {
        clearTimeout(timer);
        chrome.storage.onChanged.removeListener(changed);
        resolve();
      }
      function check(state) { if (state?.rows?.some(row => (!selected || row.documentId === selected.documentId) && !seen.has(row.url))) done(); }
      function changed(changes, area) { if (area === "session") check(changes[key]?.newValue); }
      const timer = setTimeout(done, 6500);
      chrome.storage.onChanged.addListener(changed);
      chrome.storage.session.get(key).then(value => check(value[key]), done);
    });
  }
  return frame.result;
}
