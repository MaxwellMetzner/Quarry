// This function runs in an isolated world. Discover across frames, then activate exactly one target.
export async function playbackTarget(selected) {
  const targets = [];
  const roots = [document];
  let budget = 12000;
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    while (budget > 0 && walker.nextNode()) {
      budget--;
      if (walker.currentNode.shadowRoot) roots.push(walker.currentNode.shadowRoot);
    }
    for (const el of root.querySelectorAll('video, button, [role="button"], input[type="button"]')) {
      const rect = el.getBoundingClientRect();
      const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
      const right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
      if (right <= left || bottom <= top || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      let kind, label = "";
      if (el.localName === "video") {
        if (!el.currentSrc && !el.src && !el.srcObject && !el.querySelector("source[src]")) continue;
        kind = el.paused || el.ended ? "video" : "playing";
      } else {
        if (el.disabled || el.form || el.closest('a[href], form, [inert], [aria-disabled="true"]')) continue;
        label = (el.getAttribute("aria-label") || el.title || el.value || el.textContent || "").trim().replace(/\s+/g, " ").toLowerCase();
        if (!/^(?:(?:play|start|watch)(?: the)? video|play(?: movie)?)(?:\s*\(k\))?$/.test(label)) continue;
        if (!label.includes("video") && !el.closest('[class*="video" i],[class*="player" i],[data-player]') &&
            !el.parentElement?.querySelector("video")) continue;
        if (el.parentElement?.querySelector("audio") && !el.parentElement.querySelector("video")) continue;
        const hit = root.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (!hit || !el.contains(hit)) continue;
        kind = "button";
      }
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

export async function requestPlayback(tabId) {
  const key = "tab:" + tabId;
  const before = (await chrome.storage.session.get(key))[key]?.rows || [];
  const seen = new Set(before.map(row => row.url));
  const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: playbackTarget });
  const priority = { button: 3, video: 2, playing: 1 };
  const [best] = frames.flatMap(f => (f.result || []).map(t => ({ ...t, documentId: f.documentId })))
    .sort((a, b) => priority[b.kind] - priority[a.kind] || b.area - a.area);
  if (!best) return "missing";
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [best.documentId] }, func: playbackTarget, args: [best],
  });
  if (frame.result === "playing" || frame.result === "requested") {
    // Read once after subscribing as the player can request a manifest during the click itself.
    await new Promise(resolve => {
      function done() {
        clearTimeout(timer);
        chrome.storage.onChanged.removeListener(changed);
        resolve();
      }
      function check(state) { if (state?.rows?.some(row => !seen.has(row.url))) done(); }
      function changed(changes, area) { if (area === "session") check(changes[key]?.newValue); }
      const timer = setTimeout(done, 6500);
      chrome.storage.onChanged.addListener(changed);
      chrome.storage.session.get(key).then(value => check(value[key]), done);
    });
  }
  return frame.result;
}
